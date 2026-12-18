// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {DEFAULTS, LIMITS, isHexColor} from './lib/css.js';
import {gtkCssPath} from './lib/cssFiles.js';
import {flatpakOverridePath} from './lib/flatpak.js';
import {isValidLayout} from './lib/layout.js';
import {
    RULE_LIMITS,
    findBuiltinPreset,
    normalizeAppKey,
    parseAppRules,
    sanitizeAppRule,
    serializeAppRules,
} from './lib/presets.js';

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

function spinRow(settings, handlerIds, key, title, [min, max], subtitle = '') {
    const row = Adw.SpinRow.new_with_range(min, max, 1);
    row.set_title(title);
    if (subtitle)
        row.set_subtitle(subtitle);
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

function comboRow(settings, handlerIds, key, title, subtitle, labels, values) {
    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: Gtk.StringList.new(labels),
    });
    const syncFromSettings = () => {
        const idx = Math.max(0, values.indexOf(settings.get_string(key)));
        if (row.get_selected() !== idx)
            row.set_selected(idx);
    };
    syncFromSettings();
    row.connect('notify::selected', () => {
        const chosen = values[row.get_selected()] ?? values[0];
        if (settings.get_string(key) !== chosen)
            settings.set_string(key, chosen);
    });
    handlerIds.push(settings.connect(`changed::${key}`, syncFromSettings));
    return row;
}

function colorRow(settings, handlerIds, colorDialog, key, title) {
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
    const row = new Adw.ActionRow({title, activatable_widget: button});
    row.add_suffix(button);
    return row;
}

function parseDetectedWindows(jsonText) {
    try {
        const list = JSON.parse(jsonText);
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

export default class TrafficLightControlsProPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(680, 740);
        const handlerIds = [];
        const colorDialog = new Gtk.ColorDialog({with_alpha: false, modal: true});

        this._buildAppearancePage(window, settings, handlerIds, colorDialog);
        this._buildOverlayPage(window, settings, handlerIds, colorDialog);
        this._buildAppMenuPage(window, settings);
        this._buildAdaptersPage(window, settings);

        window.connect('close-request', () => {
            for (const id of handlerIds)
                settings.disconnect(id);
            handlerIds.length = 0;
            return false;
        });
    }

    _buildAppearancePage(window, settings, handlerIds, colorDialog) {
        const page = new Adw.PreferencesPage({
            title: _('Appearance'),
            icon_name: 'preferences-desktop-appearance-symbolic',
        });
        window.add(page);

        const placement = new Adw.PreferencesGroup({
            title: _('Button placement'),
            description: _('Button placement updates immediately across GNOME and supported apps.'),
        });
        page.add(placement);

        const layoutSwitch = new Adw.SwitchRow({
            title: _('Put window buttons on the left'),
            subtitle: _('Your previous layout is restored when turned off or when the extension is disabled'),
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

        const look = new Adw.PreferencesGroup({title: _('Traffic light style')});
        page.add(look);
        look.add(spinRow(settings, handlerIds, 'diameter', _('Circle size'), LIMITS.diameter));
        look.add(spinRow(settings, handlerIds, 'spacing', _('Gap between circles'), LIMITS.spacing));
        look.add(comboRow(
            settings, handlerIds, 'symbols',
            _('Show symbols'),
            _('High contrast mode always shows them'),
            [_('On hover and keyboard focus'), _('Always')],
            ['hover', 'always']));
        look.add(comboRow(
            settings, handlerIds, 'maximize-glyph',
            _('Green button symbol (overlays)'),
            _('Used by the compositor overlay engine'),
            [_('Diagonal resize arrows'), _('Classic plus sign')],
            ['arrows', 'plus']));

        for (const [key, title] of COLOR_KEYS)
            look.add(colorRow(settings, handlerIds, colorDialog, key, title()));

        const reset = new Adw.ButtonRow({title: _('Reset colours')});
        reset.connect('activated', () => {
            for (const [key] of COLOR_KEYS)
                settings.reset(key);
        });
        look.add(reset);
    }

    _buildOverlayPage(window, settings, handlerIds, colorDialog) {
        const page = new Adw.PreferencesPage({
            title: _('Overwrite Engine'),
            icon_name: 'view-paged-symbolic',
        });
        window.add(page);

        const engine = new Adw.PreferencesGroup({
            title: _('Compositor overwrite for non-GTK apps'),
            description: _('Draws z-ordered, interactive traffic lights directly in GNOME Shell over Chrome, T3 Code, Codex, Discord, VS Code, Qt and other custom-CSD apps.'),
        });
        page.add(engine);

        const enabledRow = new Adw.SwitchRow({
            title: _('Enable compositor overwrite'),
            subtitle: _('Overwrites unstyled buttons on apps that ignore gtk.css'),
        });
        settings.bind('overlay-enabled', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        engine.add(enabledRow);

        const modeRow = comboRow(
            settings, handlerIds, 'overlay-mode',
            _('Target windows'),
            _('Auto skips native GTK apps that already use gtk.css'),
            [
                _('Auto (non-GTK and custom titlebars)'),
                _('Only apps enabled in Per-App Rules'),
                _('All windows except disabled rules'),
            ],
            ['auto', 'allowlist', 'all']);
        settings.bind('overlay-enabled', modeRow, 'sensitive', Gio.SettingsBindFlags.GET);
        engine.add(modeRow);

        const maskRow = comboRow(
            settings, handlerIds, 'overlay-mask-mode',
            _('Default button cover'),
            _('Auto-match samples each window titlebar colour to erase the original buttons cleanly'),
            [
                _('Auto-match titlebar colour'),
                _('Adaptive capsule pill'),
                _('Custom solid colour'),
                _('Transparent (no backdrop)'),
            ],
            ['auto', 'pill', 'custom', 'transparent']);
        settings.bind('overlay-enabled', maskRow, 'sensitive', Gio.SettingsBindFlags.GET);
        engine.add(maskRow);

        const maskColorRow = colorRow(settings, handlerIds, colorDialog, 'overlay-mask-color',
            _('Custom cover colour'));
        settings.bind('overlay-enabled', maskColorRow, 'sensitive', Gio.SettingsBindFlags.GET);
        engine.add(maskColorRow);

        const defaults = new Adw.PreferencesGroup({
            title: _('Default overlay placement'),
            description: _('Used for apps without a built-in preset or custom rule. Right-click any overlaid traffic lights on screen to resample colour, flip side, or disable for that app.'),
        });
        page.add(defaults);

        defaults.add(comboRow(
            settings, handlerIds, 'overlay-corner',
            _('Default corner'),
            _('Auto follows your GNOME button-layout side'),
            [_('Auto (follow button layout)'), _('Top-left'), _('Top-right')],
            ['auto', 'left', 'right']));
        defaults.add(spinRow(settings, handlerIds, 'overlay-offset-x', _('Horizontal inset (px)'), RULE_LIMITS.offsetX));
        defaults.add(spinRow(settings, handlerIds, 'overlay-offset-y', _('Top inset (px)'), RULE_LIMITS.offsetY));
        defaults.add(spinRow(settings, handlerIds, 'overlay-cover-width', _('Cover width (px)'), RULE_LIMITS.coverWidth));
        defaults.add(spinRow(settings, handlerIds, 'overlay-cover-height', _('Cover height (px)'), RULE_LIMITS.coverHeight));

        const eraseSwitch = new Adw.SwitchRow({
            title: _('Erase old buttons on opposite corner by default'),
            subtitle: _('Built-in Electron presets (T3 Code, Codex, Discord, etc.) already enable this automatically'),
        });
        settings.bind('overlay-erase-opposite', eraseSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        defaults.add(eraseSwitch);
        defaults.add(spinRow(settings, handlerIds, 'overlay-erase-width', _('Opposite eraser width (px)'), RULE_LIMITS.eraseWidth));
        defaults.add(spinRow(settings, handlerIds, 'overlay-erase-height', _('Opposite eraser height (px)'), RULE_LIMITS.eraseHeight));

        // Live currently-open windows picker.
        const openGroup = new Adw.PreferencesGroup({
            title: _('Currently open apps'),
            description: _('Click Tune on any open app to adjust its overlay live on screen.'),
        });
        page.add(openGroup);
        let openRows = [];

        const rebuildOpenApps = () => {
            for (const r of openRows)
                openGroup.remove(r);
            openRows = [];
            const detected = parseDetectedWindows(settings.get_string('detected-windows'));
            if (detected.length === 0) {
                const empty = new Adw.ActionRow({
                    title: _('No open application windows reported'),
                    subtitle: _('Open Chrome, T3 Code, Codex or another app while the extension is active'),
                });
                openGroup.add(empty);
                openRows.push(empty);
                return;
            }
            for (const item of detected) {
                const status = item.overlaid
                    ? _('Overlaid (%s%s)').replace('%s', item.corner ?? 'left')
                        .replace('%s', item.presetKey ? ` · ${item.presetKey} preset` : '')
                    : _('Not overlaid (%s)').replace('%s', item.reason);
                const row = new Adw.ActionRow({
                    title: item.appKey,
                    subtitle: status,
                    use_markup: false,
                });
                const tuneBtn = new Gtk.Button({
                    label: _('Tune'),
                    valign: Gtk.Align.CENTER,
                });
                tuneBtn.connect('clicked', () =>
                    this._openRuleDialog(window, settings, colorDialog, item.appKey));
                row.add_suffix(tuneBtn);
                openGroup.add(row);
                openRows.push(row);
            }
        };
        rebuildOpenApps();
        handlerIds.push(settings.connect('changed::detected-windows', rebuildOpenApps));

        // Saved custom per-app rules group.
        const rulesGroup = new Adw.PreferencesGroup({
            title: _('Custom per-app rules'),
            description: _('Overrides built-in presets for specific window classes (wm_class).'),
        });
        page.add(rulesGroup);

        const addEntry = new Adw.EntryRow({
            title: _('Add app by wm_class (e.g. google-chrome, t3code, chatgpt)'),
            show_apply_button: true,
        });
        addEntry.connect('apply', () => {
            const key = normalizeAppKey(addEntry.get_text());
            if (!key)
                return;
            addEntry.set_text('');
            this._openRuleDialog(window, settings, colorDialog, key);
        });
        rulesGroup.add(addEntry);

        let ruleRows = [];
        const rebuildRules = () => {
            for (const r of ruleRows)
                rulesGroup.remove(r);
            ruleRows = [];
            const rules = parseAppRules(settings.get_string('overlay-app-rules'));
            for (const key of Object.keys(rules).sort()) {
                const rule = rules[key];
                const summary = [
                    rule.mode ? `mode: ${rule.mode}` : null,
                    rule.corner ? `corner: ${rule.corner}` : null,
                    rule.maskMode ? `cover: ${rule.maskMode}` : null,
                    Number.isFinite(rule.offsetX) ? `x:${rule.offsetX}` : null,
                    Number.isFinite(rule.offsetY) ? `y:${rule.offsetY}` : null,
                    Number.isFinite(rule.coverWidth) ? `${rule.coverWidth}×${rule.coverHeight ?? '?'}` : null,
                ].filter(Boolean).join(' · ');

                const row = new Adw.ActionRow({
                    title: key,
                    subtitle: summary || _('Custom rule'),
                });
                const editBtn = new Gtk.Button({
                    label: _('Edit'),
                    valign: Gtk.Align.CENTER,
                });
                editBtn.connect('clicked', () =>
                    this._openRuleDialog(window, settings, colorDialog, key));
                const delBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                    tooltip_text: _('Remove custom rule'),
                });
                delBtn.connect('clicked', () => {
                    const next = parseAppRules(settings.get_string('overlay-app-rules'));
                    delete next[key];
                    settings.set_string('overlay-app-rules', serializeAppRules(next));
                });
                row.add_suffix(editBtn);
                row.add_suffix(delBtn);
                rulesGroup.add(row);
                ruleRows.push(row);
            }
        };
        rebuildRules();
        handlerIds.push(settings.connect('changed::overlay-app-rules', rebuildRules));
    }

    _openRuleDialog(window, settings, colorDialog, appKey) {
        const key = normalizeAppKey(appKey);
        if (!key)
            return;

        const rules = parseAppRules(settings.get_string('overlay-app-rules'));
        const preset = findBuiltinPreset([key])?.preset ?? {};
        const current = {...rules[key]};

        const savePatch = patch => {
            const latest = parseAppRules(settings.get_string('overlay-app-rules'));
            latest[key] = sanitizeAppRule({...(latest[key] ?? {}), ...patch});
            settings.set_string('overlay-app-rules', serializeAppRules(latest));
        };

        const dialog = new Adw.Dialog({
            title: _('Tune "%s"').replace('%s', key),
            content_width: 440,
            content_height: 520,
        });

        const toolbar = new Adw.ToolbarView();
        toolbar.add_top_bar(new Adw.HeaderBar());

        const prefsPage = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            description: preset.label
                ? _('Built-in preset detected: %s. Changes apply live to open windows.').replace('%s', preset.label)
                : _('Changes apply live to open windows.'),
        });
        prefsPage.add(group);

        const modeValues = ['auto', 'force', 'off'];
        const modeRow = new Adw.ComboRow({
            title: _('Overlay mode'),
            model: Gtk.StringList.new([_('Auto'), _('Always show overlay'), _('Never show overlay')]),
            selected: Math.max(0, modeValues.indexOf(current.mode ?? 'auto')),
        });
        modeRow.connect('notify::selected', () =>
            savePatch({mode: modeValues[modeRow.get_selected()] ?? 'auto'}));
        group.add(modeRow);

        const cornerValues = ['auto', 'left', 'right'];
        const cornerRow = new Adw.ComboRow({
            title: _('Corner'),
            model: Gtk.StringList.new([_('Auto / preset'), _('Top-left'), _('Top-right')]),
            selected: Math.max(0, cornerValues.indexOf(current.corner ?? preset.corner ?? 'auto')),
        });
        cornerRow.connect('notify::selected', () =>
            savePatch({corner: cornerValues[cornerRow.get_selected()] ?? 'auto'}));
        group.add(cornerRow);

        const maskValues = ['auto', 'pill', 'custom', 'transparent'];
        const maskRow = new Adw.ComboRow({
            title: _('Button cover style'),
            model: Gtk.StringList.new([
                _('Auto-match titlebar colour'),
                _('Adaptive pill'),
                _('Custom colour'),
                _('Transparent'),
            ]),
            selected: Math.max(0, maskValues.indexOf(
                current.maskMode ?? preset.maskMode ?? settings.get_string('overlay-mask-mode'))),
        });
        maskRow.connect('notify::selected', () =>
            savePatch({maskMode: maskValues[maskRow.get_selected()] ?? 'auto'}));
        group.add(maskRow);

        const customBtn = new Gtk.ColorDialogButton({
            dialog: colorDialog,
            rgba: hexToRgba(current.maskColor ?? settings.get_string('overlay-mask-color')),
            valign: Gtk.Align.CENTER,
        });
        customBtn.connect('notify::rgba', () =>
            savePatch({maskColor: rgbaToHex(customBtn.get_rgba())}));
        const colorAction = new Adw.ActionRow({title: _('Custom cover colour'), activatable_widget: customBtn});
        colorAction.add_suffix(customBtn);
        group.add(colorAction);

        const makeSpin = (field, label, fallback) => {
            const [min, max] = RULE_LIMITS[field === 'maximizedOffsetY' ? 'offsetY' : field];
            const row = Adw.SpinRow.new_with_range(min, max, 1);
            row.set_title(label);
            const custom = field === 'maximizedOffsetY' ? current.offsetY : undefined;
            row.set_value(current[field] ?? custom ?? preset[field] ?? fallback);
            row.connect('notify::value', () => savePatch({[field]: Math.round(row.get_value())}));
            return row;
        };

        group.add(makeSpin('offsetX', _('Horizontal inset (px)'), settings.get_int('overlay-offset-x')));
        group.add(makeSpin('offsetY', _('Top inset (px)'), settings.get_int('overlay-offset-y')));
        group.add(makeSpin('maximizedOffsetY', _('Maximized top inset (px)'),
            current.offsetY ?? preset.offsetY ?? settings.get_int('overlay-offset-y')));
        group.add(makeSpin('coverWidth', _('Cover width (px)'), settings.get_int('overlay-cover-width')));
        group.add(makeSpin('coverHeight', _('Cover height (px)'), settings.get_int('overlay-cover-height')));

        const eraseRow = new Adw.SwitchRow({
            title: _('Erase old buttons on opposite corner'),
            subtitle: _('Covers and blocks Electron/custom top-right min/max/close buttons with an auto-matched patch'),
            active: current.eraseOpposite ?? preset.eraseOpposite ?? settings.get_boolean('overlay-erase-opposite'),
        });
        eraseRow.connect('notify::active', () => savePatch({eraseOpposite: eraseRow.get_active()}));
        group.add(eraseRow);

        group.add(makeSpin('eraseWidth', _('Opposite eraser width (px)'), settings.get_int('overlay-erase-width')));
        group.add(makeSpin('eraseHeight', _('Opposite eraser height (px)'), settings.get_int('overlay-erase-height')));

        const resetRow = new Adw.ButtonRow({title: _('Reset to preset / defaults')});
        resetRow.connect('activated', () => {
            const latest = parseAppRules(settings.get_string('overlay-app-rules'));
            delete latest[key];
            settings.set_string('overlay-app-rules', serializeAppRules(latest));
            dialog.close();
        });
        group.add(resetRow);

        toolbar.set_content(prefsPage);
        dialog.set_child(toolbar);
        dialog.present(window);
    }

    _buildAppMenuPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: _('Top Bar Menu'),
            icon_name: 'open-menu-symbolic',
        });
        window.add(page);

        const mainGroup = new Adw.PreferencesGroup({
            title: _('Focused-app menu bar'),
            description: _('Uses only the free gap between the workspace indicator and centered clock. Automatically collapses to a compact button or hides before moving any panel element. Local in-window menus remain active.'),
        });
        page.add(mainGroup);

        const enabledRow = new Adw.SwitchRow({
            title: _('Show focused-app menu in top bar'),
            subtitle: _('Displays the focused app name, exported commands, and Window menu'),
        });
        settings.bind('appmenu-enabled', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        mainGroup.add(enabledRow);

        const compactRow = new Adw.SwitchRow({
            title: _('Always use compact single-button mode'),
            subtitle: _('Shows a single "<App Name> ▾" menu button instead of a horizontal menu strip'),
        });
        settings.bind('appmenu-compact-only', compactRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('appmenu-enabled', compactRow, 'sensitive', Gio.SettingsBindFlags.GET);
        mainGroup.add(compactRow);

        const allMonitorsRow = new Adw.SwitchRow({
            title: _('Show the menu bar on every monitor'),
            subtitle: _('Adds a top bar with the app menus and a clock to each extended display, as macOS does. Bars on monitors without the focused window are dimmed.'),
        });
        settings.bind('appmenu-all-monitors', allMonitorsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('appmenu-enabled', allMonitorsRow, 'sensitive', Gio.SettingsBindFlags.GET);
        mainGroup.add(allMonitorsRow);

        const sourcesGroup = new Adw.PreferencesGroup({
            title: _('Command sources'),
            description: _('Real exported menus and actions are always preferred. Shortcut profiles are clearly labeled in the menu footer.'),
        });
        page.add(sourcesGroup);

        for (const [key, title, subtitle] of [
            [
                'appmenu-gtk-actions',
                _('Exported GTK 4 / libadwaita actions'),
                _('Reads real org.gtk.Menus and org.gtk.Actions (live enabled and checked states)'),
            ],
            [
                'appmenu-dbus-registrar',
                _('Canonical DBusMenu registrar'),
                _('Receives live menus exported by Qt, Electron and GTK 3 apps via com.canonical.AppMenu.Registrar'),
            ],
            [
                'appmenu-shortcut-profiles',
                _('Labeled shortcut profiles for non-exporting apps'),
                _('Provides shortcut-based File/Edit/View commands for Chrome, T3 Code, Codex, VS Code, Firefox, Discord and terminals'),
            ],
            [
                'appmenu-show-window-menu',
                _('Include Window menu'),
                _('Genuine Minimize, Maximize, Tile Left/Right, Fullscreen, Always on Top and open-window switcher'),
            ],
        ]) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            settings.bind('appmenu-enabled', row, 'sensitive', Gio.SettingsBindFlags.GET);
            sourcesGroup.add(row);
        }
    }

    _buildAdaptersPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: _('Native Adapters'),
            icon_name: 'application-x-executable-symbolic',
        });
        window.add(page);

        const nativeGroup = new Adw.PreferencesGroup({
            title: _('Native toolkit styling'),
            description: _('Native CSS styling runs inside the application itself with zero compositor overhead. Open apps pick up CSS changes after restarting.'),
        });
        page.add(nativeGroup);

        for (const [key, title, version] of [
            ['apply-gtk4', _('Style GTK 4, libadwaita and X11 server frames'), '4.0'],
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
            nativeGroup.add(row);
        }

        const fpPath = flatpakOverridePath();
        const fpRow = new Adw.SwitchRow({
            title: _('Expose gtk.css to Flatpak apps'),
            subtitle: isSymlink(fpPath)
                ? _('%s is a symbolic link, so it will not be changed').replace('%s', fpPath)
                : _('Manages xdg-config/gtk-3.0:ro and gtk-4.0:ro in %s').replace('%s', fpPath),
        });
        settings.bind('apply-flatpak', fpRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        nativeGroup.add(fpRow);

        const ffRow = new Adw.SwitchRow({
            title: _('Style Firefox natively (userChrome.css)'),
            subtitle: _('Writes userChrome.css in native, Flatpak and Snap profiles. In Firefox about:config, enable toolkit.legacyUserProfileCustomizations.stylesheets and restart Firefox. Restore its previous value manually when finished.'),
        });
        settings.bind('apply-firefox', ffRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        nativeGroup.add(ffRow);

        const tips = new Adw.PreferencesGroup({title: _('Pro shortcuts')});
        page.add(tips);
        tips.add(new Adw.ActionRow({
            title: _('Right-click overlaid traffic lights'),
            subtitle: _('Tile Left/Right Half, Fullscreen, Always on Top, Resample Titlebar Color, Flip Corner, or Hide Overlay for that app.'),
        }));
        tips.add(new Adw.ActionRow({
            title: _('Alt+Click or Shift+Click Green'),
            subtitle: _('Toggles Fullscreen directly on overlaid windows.'),
        }));
    }
}
