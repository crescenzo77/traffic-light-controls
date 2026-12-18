// SPDX-License-Identifier: GPL-2.0-or-later
//
// Traffic Light Window Controls Pro
//
// Combines four reversible layers so traffic-light window controls work across
// every desktop toolkit on GNOME 50/51:
//   1. Native GTK 4 / libadwaita + GTK 3 managed blocks in gtk.css (covers
//      GNOME apps and XWayland SSD frames via mutter-x11-frames).
//   2. Optional read-only Flatpak override for xdg-config/gtk-{3.0,4.0}:ro.
//   3. Optional native Firefox userChrome.css managed blocks.
//   4. Z-ordered compositor overlay in global.window_group with live auto-sampled
//      titlebar masking for Chrome, Electron (T3 Code, Codex, Discord, VS Code),
//      Qt and other custom-CSD apps.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {AppMenuBar} from './lib/appMenuBar.js';
import {buildGtk3Css, buildGtk4Css, normalizeOptions} from './lib/css.js';
import {gtkCssPath, syncGtkFiles, tryEdit} from './lib/cssFiles.js';
import {syncFirefox} from './lib/firefox.js';
import {
    FLATPAK_GTK3_TOKEN,
    FLATPAK_GTK4_TOKEN,
    clearFlatpakOverrides,
    flatpakOverridePath,
    syncFlatpakOverrides,
} from './lib/flatpak.js';
import {DEFAULT_LAYOUT, isValidLayout, planApply, planRestore} from './lib/layout.js';
import {OverlayManager} from './lib/overlayManager.js';
import {parseAppRules, sanitizeAppRule, serializeAppRules} from './lib/presets.js';

const LOG_PREFIX = '[traffic-light-controls-pro]';

const FILE_STYLE_KEYS = new Set([
    'apply-gtk4', 'apply-gtk3', 'apply-flatpak', 'apply-firefox',
    'diameter', 'spacing', 'symbols',
    'close-color', 'minimize-color', 'maximize-color',
]);
const LAYOUT_KEYS = new Set(['apply-button-layout', 'button-layout']);
const OVERLAY_KEYS = new Set([
    'diameter', 'spacing', 'symbols', 'maximize-glyph',
    'close-color', 'minimize-color', 'maximize-color',
    'apply-gtk4', 'apply-gtk3', 'apply-flatpak', 'apply-firefox',
    'overlay-enabled', 'overlay-mode', 'overlay-mask-mode', 'overlay-mask-color',
    'overlay-corner', 'overlay-offset-x', 'overlay-offset-y',
    'overlay-cover-width', 'overlay-cover-height',
    'overlay-erase-opposite', 'overlay-erase-width', 'overlay-erase-height',
    'overlay-app-rules',
]);
const APPMENU_KEYS = new Set([
    'appmenu-enabled', 'appmenu-show-window-menu', 'appmenu-dbus-registrar',
    'appmenu-gtk-actions', 'appmenu-shortcut-profiles', 'appmenu-compact-only',
    'appmenu-all-monitors',
]);

const TOOLKITS = [
    {version: '4.0', key: 'apply-gtk4', build: buildGtk4Css},
    {version: '3.0', key: 'apply-gtk3', build: buildGtk3Css},
];

// File edits run sequentially across enable/disable cycles so a removal started
// by disable() never interleaves with the next enable().
let fileQueue = null;

function enqueue(job) {
    fileQueue = (fileQueue ?? Promise.resolve())
        .then(job)
        .catch(e => console.error(`${LOG_PREFIX} file sync failed`, e));
    const pending = fileQueue;
    pending.then(() => {
        if (fileQueue === pending)
            fileQueue = null;
    });
    return pending;
}

function optionalSettings(schemaId, key) {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source?.lookup(schemaId, true);
    if (!schema?.has_key(key))
        return null;
    return new Gio.Settings({schema_id: schemaId});
}

async function syncAllFiles(settings, plan, active = () => true) {
    await syncGtkFiles(settings, plan.gtk, active);
    const path = flatpakOverridePath();
    const previous = settings.get_strv('added-flatpak-overrides');
    const created = settings.get_boolean('created-flatpak-override-file');
    if (plan.flatpakTokens.length || previous.length) {
        const result = await tryEdit(path, () => plan.flatpakTokens.length
            ? syncFlatpakOverrides(path, plan.flatpakTokens, previous, active)
            : clearFlatpakOverrides(path, previous, {deleteIfEmpty: created}, active));
        if (result) {
            settings.set_strv('added-flatpak-overrides', result.trackedTokens ?? []);
            if (result.created || result.unowned || !result.trackedTokens?.length)
                settings.set_boolean('created-flatpak-override-file', Boolean(result.created));
        }
    }
    if (!active())
        return [];
    return syncFirefox(settings, plan.applyFirefox ? plan.options : null, active);
}

export default class TrafficLightControlsProExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._lifetime = {active: true};
        this._wmSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._ifaceSettings = optionalSettings('org.gnome.desktop.interface', 'color-scheme');
        this._a11ySettings = optionalSettings('org.gnome.desktop.a11y.interface', 'high-contrast');
        this._firefoxApplied = [];
        this._settings.reset('detected-windows');
        this._styleTimeoutId = 0;

        this._settings.connectObject('changed', (_settings, key) => {
            if (FILE_STYLE_KEYS.has(key))
                this._scheduleFileSync();
            if (LAYOUT_KEYS.has(key))
                this._syncButtonLayout();
            if (OVERLAY_KEYS.has(key))
                this._overlayManager?.reconcileAll();
            if (APPMENU_KEYS.has(key))
                this._appMenuBar?.reconcileConfig();
        }, this);

        this._wmSettings.connectObject('changed::button-layout', () => {
            this._overlayManager?.reconcileAll();
        }, this);

        this._ifaceSettings?.connectObject('changed::color-scheme', () => {
            this._overlayManager?.reconcileAll({resampleColors: true});
        }, this);

        this._a11ySettings?.connectObject(
            'changed::high-contrast', () => {
                this._scheduleFileSync();
                this._overlayManager?.reconcileAll();
            },
            'changed::reduced-motion', () => {
                this._scheduleFileSync();
                this._overlayManager?.reconcileAll();
            },
            this);

        this._syncButtonLayout();
        this._queueFileSync();

        this._overlayManager = new OverlayManager({
            getConfig: () => this._buildOverlayConfig(),
            onUpdateAppRule: (appKey, patch) => this._updateAppRule(appKey, patch),
            onOpenPrefs: () => this.openPreferences(),
            onDetectedWindowsChanged: json => {
                if (this._settings && this._settings.get_string('detected-windows') !== json)
                    this._settings.set_string('detected-windows', json);
            },
        });

        this._appMenuBar = new AppMenuBar({
            getConfig: () => this._buildAppMenuConfig(),
        });
    }

    // Runs in unlock-dialog session mode too so screen locks do not move
    // window buttons back and rewrite config files twice per lock.
    disable() {
        this._lifetime.active = false;
        if (this._styleTimeoutId) {
            GLib.source_remove(this._styleTimeoutId);
            this._styleTimeoutId = 0;
        }
        this._appMenuBar?.destroy();
        this._appMenuBar = null;
        this._overlayManager?.destroy();
        this._overlayManager = null;

        this._settings.disconnectObject(this);
        this._wmSettings.disconnectObject(this);
        this._ifaceSettings?.disconnectObject(this);
        this._a11ySettings?.disconnectObject(this);

        this._restoreButtonLayout();
        const settings = this._settings;
        const plan = {
            gtk: TOOLKITS.map(({version}) => ({path: gtkCssPath(version), css: null})),
            flatpakTokens: [],
            applyFirefox: false,
            options: null,
        };
        settings.reset('detected-windows');
        enqueue(() => syncAllFiles(settings, plan));

        this._settings = null;
        this._wmSettings = null;
        this._ifaceSettings = null;
        this._a11ySettings = null;
    }

    _isReducedMotion() {
        if (!this._a11ySettings?.settings_schema.has_key('reduced-motion'))
            return false;
        const val = this._a11ySettings.get_value('reduced-motion');
        if (val.is_of_type(new GLib.VariantType('b')))
            return val.get_boolean();
        if (val.is_of_type(new GLib.VariantType('s')))
            return val.get_string()[0] === 'reduce';
        return false;
    }

    _styleOptions() {
        const s = this._settings;
        return normalizeOptions({
            diameter: s.get_int('diameter'),
            spacing: s.get_int('spacing'),
            symbols: s.get_string('symbols'),
            maximizeGlyph: s.get_string('maximize-glyph'),
            closeColor: s.get_string('close-color'),
            minimizeColor: s.get_string('minimize-color'),
            maximizeColor: s.get_string('maximize-color'),
            highContrast: this._a11ySettings?.get_boolean('high-contrast') ?? false,
            reducedMotion: this._isReducedMotion(),
        });
    }

    _preferDark() {
        const scheme = this._ifaceSettings?.get_string('color-scheme') ?? 'default';
        return scheme === 'prefer-dark';
    }

    _buildAppMenuConfig() {
        const s = this._settings;
        return {
            enabled: s.get_boolean('appmenu-enabled'),
            showWindowMenu: s.get_boolean('appmenu-show-window-menu'),
            dbusRegistrar: s.get_boolean('appmenu-dbus-registrar'),
            gtkActions: s.get_boolean('appmenu-gtk-actions'),
            shortcutProfiles: s.get_boolean('appmenu-shortcut-profiles'),
            compactOnly: s.get_boolean('appmenu-compact-only'),
            allMonitors: s.get_boolean('appmenu-all-monitors'),
        };
    }

    _buildOverlayConfig() {
        const s = this._settings;
        return {
            overlayEnabled: s.get_boolean('overlay-enabled'),
            overlayMode: s.get_string('overlay-mode'),
            defaultMaskMode: s.get_string('overlay-mask-mode'),
            defaultMaskColor: s.get_string('overlay-mask-color'),
            defaultCorner: s.get_string('overlay-corner'),
            defaultOffsetX: s.get_int('overlay-offset-x'),
            defaultOffsetY: s.get_int('overlay-offset-y'),
            defaultCoverWidth: s.get_int('overlay-cover-width'),
            defaultCoverHeight: s.get_int('overlay-cover-height'),
            defaultEraseOpposite: s.get_boolean('overlay-erase-opposite'),
            defaultEraseWidth: s.get_int('overlay-erase-width'),
            defaultEraseHeight: s.get_int('overlay-erase-height'),
            appRules: parseAppRules(s.get_string('overlay-app-rules')),
            buttonLayout: this._wmSettings.get_string('button-layout'),
            styleOptions: this._styleOptions(),
            preferDark: this._preferDark(),
            adapters: {
                applyGtk4: s.get_boolean('apply-gtk4'),
                applyGtk3: s.get_boolean('apply-gtk3'),
                applyFlatpak: s.get_boolean('apply-flatpak'),
                applyFirefox: s.get_boolean('apply-firefox'),
                firefoxApplied: this._firefoxApplied,
            },
        };
    }

    _updateAppRule(appKey, patch) {
        if (!this._settings || !appKey)
            return;
        const rules = parseAppRules(this._settings.get_string('overlay-app-rules'));
        const next = sanitizeAppRule({...(rules[appKey] ?? {}), ...patch});
        rules[appKey] = next;
        this._settings.set_string('overlay-app-rules', serializeAppRules(rules));
    }

    _layoutState() {
        return {
            valid: this._settings.get_boolean('saved-button-layout-valid'),
            saved: this._settings.get_string('saved-button-layout'),
            applied: this._settings.get_string('applied-button-layout'),
        };
    }

    _storeLayoutState(state) {
        this._settings.set_boolean('saved-button-layout-valid', state.valid);
        this._settings.set_string('saved-button-layout', state.saved);
        this._settings.set_string('applied-button-layout', state.applied);
    }

    _syncButtonLayout() {
        if (!this._settings.get_boolean('apply-button-layout')) {
            this._restoreButtonLayout();
            return;
        }
        let desired = this._settings.get_string('button-layout');
        if (!isValidLayout(desired)) {
            console.warn(`${LOG_PREFIX} ignoring invalid button layout "${desired}"`);
            desired = DEFAULT_LAYOUT;
        }
        const current = this._wmSettings.get_string('button-layout');
        const previous = this._layoutState();
        const {write, state} = planApply({current, desired, state: previous});
        if (write !== null && !this._wmSettings.is_writable('button-layout'))
            return;
        if (write !== null && (!previous.valid || current !== previous.applied)) {
            this._settings.set_boolean('saved-layout-was-default',
                this._wmSettings.get_user_value('button-layout') === null);
        }
        this._storeLayoutState(state);
        if (write !== null)
            this._wmSettings.set_string('button-layout', write);
    }

    _restoreButtonLayout() {
        const current = this._wmSettings.get_string('button-layout');
        const {write, state} = planRestore({current, state: this._layoutState()});
        if (write !== null) {
            if (!this._wmSettings.is_writable('button-layout'))
                return;
            if (this._settings.get_boolean('saved-layout-was-default'))
                this._wmSettings.reset('button-layout');
            else if (!this._wmSettings.set_string('button-layout', write))
                return;
        }
        this._settings.reset('saved-layout-was-default');
        this._storeLayoutState(state);
    }

    _scheduleFileSync() {
        if (this._styleTimeoutId)
            return;
        this._styleTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._styleTimeoutId = 0;
            this._queueFileSync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueFileSync() {
        const s = this._settings;
        const options = this._styleOptions();
        const flatpakTokens = [];
        if (s.get_boolean('apply-flatpak')) {
            if (s.get_boolean('apply-gtk4'))
                flatpakTokens.push(FLATPAK_GTK4_TOKEN);
            if (s.get_boolean('apply-gtk3'))
                flatpakTokens.push(FLATPAK_GTK3_TOKEN);
        }
        const plan = {
            gtk: TOOLKITS.map(({version, key, build}) => ({
                path: gtkCssPath(version),
                css: s.get_boolean(key) ? build(options) : null,
            })),
            flatpakTokens,
            applyFirefox: s.get_boolean('apply-firefox'),
            options,
        };
        const lifetime = this._lifetime;
        enqueue(async () => {
            const applied = await syncAllFiles(s, plan, () => lifetime.active);
            if (lifetime.active && this._firefoxApplied.join() !== applied.join()) {
                this._firefoxApplied = applied;
                this._overlayManager?.reconcileAll();
            }
        });
    }
}
