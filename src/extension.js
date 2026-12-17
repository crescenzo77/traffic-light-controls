// SPDX-License-Identifier: GPL-2.0-or-later
//
// Traffic Light Window Controls
//
// Moves close, minimize and maximize to the left of window title bars and
// draws them as coloured circles. It changes two things, and undoes both when
// disabled:
//   1. org.gnome.desktop.wm.preferences button-layout, with the previous value
//      saved and restored unless the user has changed it in the meantime.
//   2. A clearly marked block appended to ~/.config/gtk-4.0/gtk.css and
//      ~/.config/gtk-3.0/gtk.css. Everything else in those files is kept.
//
// It adds nothing to the Shell's own UI. The top bar, clock, dock, indicators
// and application menus are not touched.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {buildGtk3Css, buildGtk4Css, prefersReducedMotion} from './lib/css.js';
import {applyBlock, clearBlock, gtkCssPath} from './lib/cssFiles.js';
import {DEFAULT_LAYOUT, isValidLayout, planApply, planRestore} from './lib/layout.js';

const LOG_PREFIX = '[traffic-light-controls]';

const STYLE_KEYS = new Set([
    'apply-gtk4', 'apply-gtk3', 'diameter', 'spacing', 'symbols',
    'close-color', 'minimize-color', 'maximize-color',
]);
const LAYOUT_KEYS = new Set(['apply-button-layout', 'button-layout']);

const TOOLKITS = [
    {version: '4.0', key: 'apply-gtk4', build: buildGtk4Css},
    {version: '3.0', key: 'apply-gtk3', build: buildGtk3Css},
];

// File edits run one after another, across enable/disable cycles too, so a
// removal started by disable() can never interleave with the next enable().
let fileQueue = null;

function enqueue(job) {
    fileQueue = (fileQueue ?? Promise.resolve())
        .then(job)
        .catch(e => console.error(`${LOG_PREFIX} updating gtk.css failed`, e));
    return fileQueue;
}

function optionalSettings(schemaId, key) {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source?.lookup(schemaId, true);
    if (!schema?.has_key(key))
        return null;
    return new Gio.Settings({schema_id: schemaId});
}

function reportStatus(path, status) {
    if (status === 'skipped-symlink')
        console.warn(`${LOG_PREFIX} ${path} is a symbolic link; left unchanged`);
    else if (status === 'skipped-malformed')
        console.warn(`${LOG_PREFIX} ${path} has an unterminated managed block; left unchanged`);
}

async function syncFiles(settings, wanted) {
    let created = settings.get_strv('created-css-files');
    for (const {path, css} of wanted) {
        if (css !== null) {
            // eslint-disable-next-line no-await-in-loop
            const result = await applyBlock(path, css);
            reportStatus(path, result.status);
            if (result.created && !created.includes(path))
                created = [...created, path];
        } else {
            // eslint-disable-next-line no-await-in-loop
            const result = await clearBlock(path, {deleteIfEmpty: created.includes(path)});
            reportStatus(path, result.status);
            if (result.deleted || result.status === 'absent')
                created = created.filter(p => p !== path);
        }
    }
    settings.set_strv('created-css-files', created);
}

export default class TrafficLightControlsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._wmSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._a11ySettings = optionalSettings('org.gnome.desktop.a11y.interface', 'high-contrast');

        this._settings.connectObject('changed', (_settings, key) => {
            if (STYLE_KEYS.has(key))
                this._scheduleStyles();
            else if (LAYOUT_KEYS.has(key))
                this._syncButtonLayout();
        }, this);
        this._a11ySettings?.connectObject(
            'changed::high-contrast', () => this._scheduleStyles(),
            'changed::reduced-motion', () => this._scheduleStyles(),
            this);

        this._syncButtonLayout();
        this._queueStyles();
    }

    // The extension also runs in the unlock-dialog session mode. Disabling on
    // every screen lock would move all window buttons back to the right and
    // rewrite the user's gtk.css files twice per lock. It draws nothing on
    // the lock screen.
    disable() {
        if (this._styleTimeoutId) {
            GLib.source_remove(this._styleTimeoutId);
            this._styleTimeoutId = 0;
        }
        this._settings.disconnectObject(this);
        this._a11ySettings?.disconnectObject(this);

        this._restoreButtonLayout();
        const settings = this._settings;
        const wanted = TOOLKITS.map(({version}) => ({path: gtkCssPath(version), css: null}));
        enqueue(() => syncFiles(settings, wanted));

        this._settings = null;
        this._wmSettings = null;
        this._a11ySettings = null;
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
        const {write, state} = planApply({current, desired, state: this._layoutState()});
        // Save what to restore before changing the layout.
        this._storeLayoutState(state);
        if (write !== null)
            this._wmSettings.set_string('button-layout', write);
    }

    _restoreButtonLayout() {
        const current = this._wmSettings.get_string('button-layout');
        const {write, state} = planRestore({current, state: this._layoutState()});
        if (write !== null)
            this._wmSettings.set_string('button-layout', write);
        this._storeLayoutState(state);
    }

    _scheduleStyles() {
        // Coalesce bursts of changes, such as dragging a colour or spin button.
        if (this._styleTimeoutId)
            return;
        this._styleTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._styleTimeoutId = 0;
            this._queueStyles();
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueStyles() {
        const s = this._settings;
        const options = {
            diameter: s.get_int('diameter'),
            spacing: s.get_int('spacing'),
            symbols: s.get_string('symbols'),
            closeColor: s.get_string('close-color'),
            minimizeColor: s.get_string('minimize-color'),
            maximizeColor: s.get_string('maximize-color'),
            highContrast: this._a11ySettings?.get_boolean('high-contrast') ?? false,
            reducedMotion: this._a11ySettings?.settings_schema.has_key('reduced-motion')
                ? prefersReducedMotion(this._a11ySettings.get_value('reduced-motion').recursiveUnpack())
                : false,
        };
        const wanted = TOOLKITS.map(({version, key, build}) => ({
            path: gtkCssPath(version),
            css: s.get_boolean(key) ? build(options) : null,
        }));
        enqueue(() => syncFiles(s, wanted));
    }
}
