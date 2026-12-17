// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {DEFAULTS, LIMITS, isHexColor} from './lib/css.js';
import {gtkCssPath} from './lib/cssFiles.js';
import {isValidLayout} from './lib/layout.js';

const COLOR_KEYS = [
    ['close-color', () => _('Close'), DEFAULTS.closeColor],
    ['minimize-color', () => _('Minimize'), DEFAULTS.minimizeColor],
    ['maximize-color', () => _('Maximize'), DEFAULTS.maximizeColor],
];

function hexToRgba(hex) {
    const rgba = new Gdk.RGBA();
    rgba.parse(isHexColor(hex) ? hex : '#808080');
    return rgba;
}

function rgbaToHex(rgba) {
    const byte = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
    return `#${byte(rgba.red)}${byte(rgba.green)}${byte(rgba.blue)}`.toUpperCase();
}

function isSymlink(path) {
    try {
        const info = Gio.File.new_for_path(path).query_info('standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        return info.get_is_symlink();
    } catch {
        return false;
    }
}

function spinRow(settings, handlerIds, key, title, [min, max]) {
    const row = Adw.SpinRow.new_with_range(min, max, 1);
    row.set_title(title);
    row.set_value(settings.get_int(key));
    row.connect('notify::value', () => {
        if (settings.get_int(key) !== row.get_value())
            settings.set_int(key, row.get_value());
    });
    handlerIds.push(settings.connect(`changed::${key}`, () => {
        if (row.get_value() !== settings.get_int(key))
            row.set_value(settings.get_int(key));
    }));
    return row;
}

export default class TrafficLightControlsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        // Keep the settings object alive for as long as the window is open.
        window._settings = settings;
        const handlerIds = [];

        const page = new Adw.PreferencesPage();
        window.add(page);

        // Where the buttons go and which apps are styled.
        const placement = new Adw.PreferencesGroup({
            title: _('Placement and apps'),
            description: _('Button placement updates open windows immediately. Open apps pick up the new look after they restart.'),
        });
        page.add(placement);

        const layoutSwitch = new Adw.SwitchRow({
            title: _('Put window buttons on the left'),
            subtitle: _('Your previous layout is restored when this is turned off or the extension is disabled'),
        });
        settings.bind('apply-button-layout', layoutSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        placement.add(layoutSwitch);

        const layoutEntry = new Adw.EntryRow({
            title: _('Button layout'),
            show_apply_button: true,
            text: settings.get_string('button-layout'),
        });
        layoutEntry.connect('apply', () => {
            const text = layoutEntry.get_text().trim();
            if (isValidLayout(text)) {
                layoutEntry.remove_css_class('error');
                settings.set_string('button-layout', text);
            } else {
                layoutEntry.add_css_class('error');
            }
        });
        settings.bind('apply-button-layout', layoutEntry, 'sensitive', Gio.SettingsBindFlags.GET);
        placement.add(layoutEntry);

        for (const [key, title, version] of [
            ['apply-gtk4', _('Style GTK 4 and libadwaita apps'), '4.0'],
            ['apply-gtk3', _('Style GTK 3 apps'), '3.0'],
        ]) {
            const path = gtkCssPath(version);
            const row = new Adw.SwitchRow({
                title,
                subtitle: isSymlink(path)
                    ? _('%s is a symbolic link, so it will not be changed').replace('%s', path)
                    : path,
            });
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            placement.add(row);
        }

        // Appearance.
        const look = new Adw.PreferencesGroup({title: _('Appearance')});
        page.add(look);
        look.add(spinRow(settings, handlerIds, 'diameter', _('Circle size'), LIMITS.diameter));
        look.add(spinRow(settings, handlerIds, 'spacing', _('Gap between circles'), LIMITS.spacing));

        const symbols = new Adw.ComboRow({
            title: _('Show symbols'),
            subtitle: _('High contrast mode always shows them'),
            model: Gtk.StringList.new([_('On hover and keyboard focus'), _('Always')]),
        });
        const symbolValues = ['hover', 'always'];
        symbols.set_selected(Math.max(0, symbolValues.indexOf(settings.get_string('symbols'))));
        symbols.connect('notify::selected', () =>
            settings.set_string('symbols', symbolValues[symbols.get_selected()] ?? 'hover'));
        look.add(symbols);

        const colorDialog = new Gtk.ColorDialog({with_alpha: false, modal: true});
        for (const [key, title] of COLOR_KEYS) {
            const button = new Gtk.ColorDialogButton({
                dialog: colorDialog,
                rgba: hexToRgba(settings.get_string(key)),
                valign: Gtk.Align.CENTER,
            });
            button.connect('notify::rgba', () => {
                const hex = rgbaToHex(button.get_rgba());
                if (settings.get_string(key) !== hex)
                    settings.set_string(key, hex);
            });
            handlerIds.push(settings.connect(`changed::${key}`, () => {
                const hex = settings.get_string(key);
                if (rgbaToHex(button.get_rgba()) !== hex && isHexColor(hex))
                    button.set_rgba(hexToRgba(hex));
            }));
            const row = new Adw.ActionRow({title: title(), activatable_widget: button});
            row.add_suffix(button);
            look.add(row);
        }

        const reset = new Adw.ButtonRow({title: _('Reset colours')});
        reset.connect('activated', () => {
            for (const [key] of COLOR_KEYS)
                settings.reset(key);
        });
        look.add(reset);

        // Limits worth knowing about.
        const notes = new Adw.PreferencesGroup({title: _('Limits')});
        page.add(notes);
        notes.add(new Adw.ActionRow({
            title: _('Apps with their own title bars'),
            subtitle: _('Chrome, Firefox, Electron apps and others that draw their own buttons keep their own look. Many can be switched to the system title bar in their settings.'),
        }));
        notes.add(new Adw.ActionRow({
            title: _('Flatpak apps'),
            subtitle: _('They see gtk.css only with access to it, for example: flatpak override --user --filesystem=xdg-config/gtk-4.0:ro --filesystem=xdg-config/gtk-3.0:ro'),
            subtitle_selectable: true,
        }));

        window.connect('close-request', () => {
            for (const id of handlerIds)
                settings.disconnect(id);
            handlerIds.length = 0;
            return false;
        });
    }
}
