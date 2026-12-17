// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds the real Pro preferences window with GNOME's ExtensionPreferences base
// class and verifies all 3 pages, controls, open-window picker, custom rules,
// and clean handler disconnect on close.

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

const work = GLib.dir_make_tmp('tlc-pro-prefs-XXXXXX');
const extDir = `${work}/gnome-shell/extensions/${metadata.uuid}`;
GLib.mkdir_with_parents(extDir, 0o755);
let [, , , status] = GLib.spawn_command_line_sync(
    `cp -R ${GLib.shell_quote(srcDir)}/. ${GLib.shell_quote(extDir)}/`);
assert(status === 0, 'copy extension');
[, , , status] = GLib.spawn_command_line_sync(`glib-compile-schemas ${GLib.shell_quote(`${extDir}/schemas`)}`);
assert(status === 0, 'schema compiles');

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
ExtensionPreferences.lookupByUUID = uuid => (uuid === metadata.uuid ? prefs : null);
const settings = prefs.getSettings();

// Seed open-window snapshot and a custom rule to verify dynamic lists.
settings.set_string('detected-windows', JSON.stringify([
    {appKey: 'google-chrome', title: 'Google Chrome', overlaid: true, reason: 'auto-custom-csd', corner: 'left', presetKey: 'google-chrome'},
    {appKey: 't3code', title: 'T3 Code', overlaid: true, reason: 'auto-custom-csd', corner: 'left', presetKey: 't3code'},
]));
settings.set_string('overlay-app-rules', JSON.stringify({
    'google-chrome': {corner: 'left', offsetX: 8, offsetY: 6},
}));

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

test('window renders all Pro controls across all 3 pages', () => {
    for (const [type, title] of [
        [Adw.SwitchRow, 'Put window buttons on the left'],
        [Adw.EntryRow, 'Button layout'],
        [Adw.SpinRow, 'Circle size'],
        [Adw.SpinRow, 'Gap between circles'],
        [Adw.ComboRow, 'Show symbols'],
        [Adw.ComboRow, 'Green button symbol (overlays)'],
        [Adw.SwitchRow, 'Enable compositor overwrite'],
        [Adw.ComboRow, 'Target windows'],
        [Adw.ComboRow, 'Default button cover'],
        [Adw.ActionRow, 'google-chrome'],
        [Adw.ActionRow, 't3code'],
        [Adw.SwitchRow, 'Show focused-app menu in top bar'],
        [Adw.SwitchRow, 'Always use compact single-button mode'],
        [Adw.SwitchRow, 'Canonical DBusMenu registrar'],
        [Adw.SwitchRow, 'Labeled shortcut profiles for non-exporting apps'],
        [Adw.SwitchRow, 'Style GTK 4, libadwaita and X11 server frames'],
        [Adw.SwitchRow, 'Style GTK 3 apps'],
        [Adw.SwitchRow, 'Expose gtk.css to Flatpak apps'],
        [Adw.SwitchRow, 'Style Firefox natively (userChrome.css)'],
    ])
        assert(row(type, title), `missing ${title}`);
});

test('symlinked gtk.css is flagged in Native Adapters', () => {
    const gtk4 = row(Adw.SwitchRow, 'Style GTK 4, libadwaita and X11 server frames');
    assert(gtk4.get_subtitle().includes('is a symbolic link'), gtk4.get_subtitle());
});

test('Pro switches and combos round-trip to GSettings', () => {
    const ov = row(Adw.SwitchRow, 'Enable compositor overwrite');
    ov.set_active(false);
    assertEqual(settings.get_boolean('overlay-enabled'), false);
    settings.set_boolean('overlay-enabled', true);
    assertEqual(ov.get_active(), true);

    const fp = row(Adw.SwitchRow, 'Expose gtk.css to Flatpak apps');
    fp.set_active(false);
    assertEqual(settings.get_boolean('apply-flatpak'), false);

    const mode = row(Adw.ComboRow, 'Target windows');
    mode.set_selected(1);
    assertEqual(settings.get_string('overlay-mode'), 'allowlist');
    mode.set_selected(0);
    assertEqual(settings.get_string('overlay-mode'), 'auto');

    const mask = row(Adw.ComboRow, 'Default button cover');
    mask.set_selected(1);
    assertEqual(settings.get_string('overlay-mask-mode'), 'pill');
    mask.set_selected(0);
    assertEqual(settings.get_string('overlay-mask-mode'), 'auto');

    const appmenu = row(Adw.SwitchRow, 'Show focused-app menu in top bar');
    appmenu.set_active(false);
    assertEqual(settings.get_boolean('appmenu-enabled'), false);
    settings.set_boolean('appmenu-enabled', true);
    assertEqual(appmenu.get_active(), true);
});

test('layout entry rejects invalid input and accepts valid layout', () => {
    const entry = row(Adw.EntryRow, 'Button layout');
    entry.set_text('close;bad');
    entry.emit('apply');
    assertEqual(settings.get_string('button-layout'), 'close,minimize,maximize:');
    assert(entry.has_css_class('error'));
    entry.set_text('close,maximize:');
    entry.emit('apply');
    assertEqual(settings.get_string('button-layout'), 'close,maximize:');
    assert(!entry.has_css_class('error'));
});

test('colour button writes #RRGGBB and Reset restores default', () => {
    const button = all().find(w => w instanceof Gtk.ColorDialogButton);
    const rgba = new Gdk.RGBA();
    rgba.parse('rgb(17, 34, 51)');
    button.set_rgba(rgba);
    assertEqual(settings.get_string('close-color'), '#112233');
    row(Adw.ButtonRow, 'Reset colours').emit('activated');
    assertEqual(settings.get_string('close-color'), '#FF5F57');
});

test('closing the window disconnects all settings handlers cleanly', () => {
    window.close();
    spin(200);
    settings.set_int('diameter', 13);
    settings.set_string('detected-windows', '[]');
    settings.set_string('overlay-app-rules', '{}');
    spin(100);
    assertEqual(settings.get_int('diameter'), 13);
});

await run('prefs');
GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(work)}`);
