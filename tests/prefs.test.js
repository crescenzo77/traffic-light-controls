// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds the real preferences window with GNOME's ExtensionPreferences base
// class (loaded from the installed gnome-shell resources) and checks that each
// control round-trips to GSettings. Run under a display with the in-memory
// settings backend:
//
//   GSETTINGS_BACKEND=memory xvfb-run -a gjs -m tests/prefs.test.js

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {assert, assertEqual, run, test} from './harness.js';

Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register();

const srcDir = GLib.build_filenamev([GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0])), 'src']);
const [, metaBytes] = GLib.file_get_contents(`${srcDir}/metadata.json`);
const metadata = JSON.parse(new TextDecoder().decode(metaBytes));

// Install a copy the way GNOME does, under gnome-shell/extensions/<uuid>, so
// GNOME's gettext can find the extension from its file path.
const work = GLib.dir_make_tmp('tlc-prefs-XXXXXX');
const extDir = `${work}/gnome-shell/extensions/${metadata.uuid}`;
GLib.mkdir_with_parents(extDir, 0o755);
let [, , , status] = GLib.spawn_command_line_sync(
    `cp -R ${GLib.shell_quote(srcDir)}/. ${GLib.shell_quote(extDir)}/`);
assert(status === 0, 'copy extension');
[, , , status] = GLib.spawn_command_line_sync(`glib-compile-schemas ${GLib.shell_quote(`${extDir}/schemas`)}`);
assert(status === 0, 'schema compiles');

// A private config directory where gtk-4.0/gtk.css is a symlink, to check the
// warning shown for it. Must be set before GLib caches the config path.
const config = `${work}/config`;
GLib.mkdir_with_parents(`${config}/gtk-4.0`, 0o755);
GLib.file_set_contents(`${config}/dotfiles.css`, '');
Gio.File.new_for_path(`${config}/gtk-4.0/gtk.css`).make_symbolic_link(`${config}/dotfiles.css`, null);
GLib.setenv('XDG_CONFIG_HOME', config, true);

Adw.init();
const {ExtensionPreferences} = await import('resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js');
const {default: Preferences} = await import(`file://${extDir}/prefs.js`);
Object.assign(metadata, {dir: Gio.File.new_for_path(extDir), path: extDir});
const prefs = new Preferences(metadata);
// The prefs app registers loaded extensions; this stands in for it.
ExtensionPreferences.lookupByUUID = uuid => (uuid === metadata.uuid ? prefs : null);
const settings = prefs.getSettings();

const window = new Adw.PreferencesWindow();
await prefs.fillPreferencesWindow(window);
window.present();

const spin = ms => {
    const until = GLib.get_monotonic_time() + ms * 1000;
    while (GLib.get_monotonic_time() < until)
        GLib.MainContext.default().iteration(false);
};
spin(300);

function* walk(widget) {
    yield widget;
    for (let c = widget.get_first_child(); c; c = c.get_next_sibling())
        yield* walk(c);
}
const all = () => [...walk(window)];
const row = (type, title) => all().find(w => w instanceof type && w.get_title?.() === title);

test('window shows the planned controls', () => {
    for (const [type, title] of [
        [Adw.SwitchRow, 'Put window buttons on the left'],
        [Adw.EntryRow, 'Button layout'],
        [Adw.SwitchRow, 'Style GTK 4 and libadwaita apps'],
        [Adw.SwitchRow, 'Style GTK 3 apps'],
        [Adw.SpinRow, 'Circle size'],
        [Adw.SpinRow, 'Gap between circles'],
        [Adw.ComboRow, 'Show symbols'],
        [Adw.ActionRow, 'Close'],
        [Adw.ActionRow, 'Minimize'],
        [Adw.ActionRow, 'Maximize'],
        [Adw.ButtonRow, 'Reset colours'],
    ])
        assert(row(type, title), `missing ${title}`);
});

test('a symlinked gtk.css is flagged, a normal path is shown', () => {
    const gtk4 = row(Adw.SwitchRow, 'Style GTK 4 and libadwaita apps');
    const gtk3 = row(Adw.SwitchRow, 'Style GTK 3 apps');
    assert(gtk4.get_subtitle().includes('is a symbolic link'), gtk4.get_subtitle());
    assertEqual(gtk3.get_subtitle(), `${config}/gtk-3.0/gtk.css`);
});

test('switches are bound both ways', () => {
    const gtk4 = row(Adw.SwitchRow, 'Style GTK 4 and libadwaita apps');
    gtk4.set_active(false);
    assertEqual(settings.get_boolean('apply-gtk4'), false);
    settings.set_boolean('apply-gtk4', true);
    assertEqual(gtk4.get_active(), true);
});

test('spin rows write integers within range', () => {
    const size = row(Adw.SpinRow, 'Circle size');
    size.set_value(12);
    assertEqual(settings.get_int('diameter'), 12);
    size.set_value(30);
    assertEqual(settings.get_int('diameter'), 16);
    settings.set_int('spacing', 6);
    assertEqual(row(Adw.SpinRow, 'Gap between circles').get_value(), 6);
});

test('symbols combo maps to hover/always', () => {
    const combo = row(Adw.ComboRow, 'Show symbols');
    combo.set_selected(1);
    assertEqual(settings.get_string('symbols'), 'always');
    combo.set_selected(0);
    assertEqual(settings.get_string('symbols'), 'hover');
});

test('layout entry rejects invalid input', () => {
    const entry = row(Adw.EntryRow, 'Button layout');
    entry.set_text('close;minimize');
    entry.emit('apply');
    assertEqual(settings.get_string('button-layout'), 'close,minimize,maximize:');
    assert(entry.has_css_class('error'), 'error style shown');
    entry.set_text('close,maximize:');
    entry.emit('apply');
    assertEqual(settings.get_string('button-layout'), 'close,maximize:');
    assert(!entry.has_css_class('error'));
});

test('colour buttons write #RRGGBB and reset restores defaults', () => {
    const button = all().find(w => w instanceof Gtk.ColorDialogButton);
    const rgba = new Gdk.RGBA();
    rgba.parse('rgb(17, 34, 51)');
    button.set_rgba(rgba);
    assertEqual(settings.get_string('close-color'), '#112233');
    row(Adw.ButtonRow, 'Reset colours').emit('activated');
    assertEqual(settings.get_string('close-color'), '#FF5F57');
    assertEqual(button.get_rgba().to_string(), 'rgb(255,95,87)');
});

test('closing the window disconnects settings handlers', () => {
    window.close();
    spin(200);
    // Would hit disposed widgets if the handlers were still connected.
    settings.set_int('diameter', 13);
    settings.set_string('close-color', '#010203');
    spin(100);
    assertEqual(settings.get_int('diameter'), 13);
});

await run('prefs');
GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(work)}`);
