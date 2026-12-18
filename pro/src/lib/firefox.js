// SPDX-License-Identifier: GPL-2.0-or-later
//
// Native Firefox userChrome.css adapter. Discovers Firefox profiles
// across native (~/.mozilla/firefox), Flatpak and Snap locations, writes
// clearly marked blocks, and removes them cleanly on disable.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {darken, normalizeOptions} from './css.js';
import {applyBlock, clearBlock, inspectFile, readText, tryEdit} from './cssFiles.js';

export const USER_JS_BEGIN =
    '// >>> traffic-light-controls-pro: managed by a GNOME Shell extension; edits inside this block are replaced >>>';
export const USER_JS_END = '// <<< traffic-light-controls-pro <<<';

const GLYPH = 'rgba(0, 0, 0, 0.65)';
const RING = 'rgba(0, 0, 0, 0.14)';
const RING_HC = 'rgba(0, 0, 0, 0.55)';

/**
 * Builds Firefox userChrome.css rules styling .titlebar-buttonbox controls
 * as macOS-style traffic lights.
 *
 * @param {object} raw options (diameter, spacing, colors, symbols, a11y)
 * @returns {string} CSS
 */
export function buildFirefoxCss(raw) {
    const o = normalizeOptions(raw);
    const hide = o.symbols === 'hover';
    const ring = o.highContrast ? RING_HC : RING;
    const marginX = (o.spacing / 2).toFixed(1);
    const glyphSize = Math.max(8, o.diameter - 4);
    const transition = o.reducedMotion ? 'none' : 'background-color 120ms ease-out, opacity 120ms ease-out';

    return `/* Window controls (Firefox userChrome.css) */
.titlebar-buttonbox {
    align-items: center !important;
    padding-inline: 10px !important;
}

.titlebar-buttonbox .titlebar-button {
    appearance: none !important;
    -moz-default-appearance: none !important;
    min-width: ${o.diameter}px !important;
    min-height: ${o.diameter}px !important;
    width: ${o.diameter}px !important;
    height: ${o.diameter}px !important;
    padding: 0 !important;
    margin: 0 ${marginX}px !important;
    border-radius: 9999px !important;
    border: none !important;
    background-image: none !important;
    box-shadow: inset 0 0 0 1px ${ring} !important;
    color: ${GLYPH} !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    transition: ${transition} !important;
}

.titlebar-buttonbox .titlebar-button > .toolbarbutton-icon {
    width: ${glyphSize}px !important;
    height: ${glyphSize}px !important;
    fill: ${GLYPH} !important;
    stroke: ${GLYPH} !important;
    opacity: ${hide ? '0' : '1'} !important;
    transition: ${transition} !important;
}

${hide ? `.titlebar-buttonbox:hover .titlebar-button > .toolbarbutton-icon,
.titlebar-buttonbox .titlebar-button:focus-visible > .toolbarbutton-icon {
    opacity: 1 !important;
}

` : ''}.titlebar-buttonbox .titlebar-close {
    background-color: ${o.closeColor} !important;
}

.titlebar-buttonbox .titlebar-min {
    background-color: ${o.minimizeColor} !important;
}

.titlebar-buttonbox .titlebar-max,
.titlebar-buttonbox .titlebar-restore {
    background-color: ${o.maximizeColor} !important;
}

:root:-moz-window-inactive .titlebar-buttonbox .titlebar-button {
    background-color: color-mix(in srgb, currentColor 26%, transparent) !important;
    box-shadow: ${o.highContrast ? `inset 0 0 0 1px ${ring}` : 'none'} !important;
}

:root:-moz-window-inactive .titlebar-buttonbox:hover .titlebar-close {
    background-color: ${o.closeColor} !important;
    box-shadow: inset 0 0 0 1px ${ring} !important;
}

:root:-moz-window-inactive .titlebar-buttonbox:hover .titlebar-min {
    background-color: ${o.minimizeColor} !important;
    box-shadow: inset 0 0 0 1px ${ring} !important;
}

:root:-moz-window-inactive .titlebar-buttonbox:hover .titlebar-max,
:root:-moz-window-inactive .titlebar-buttonbox:hover .titlebar-restore {
    background-color: ${o.maximizeColor} !important;
    box-shadow: inset 0 0 0 1px ${ring} !important;
}

.titlebar-buttonbox .titlebar-close:hover:active {
    background-color: ${darken(o.closeColor)} !important;
}

.titlebar-buttonbox .titlebar-min:hover:active {
    background-color: ${darken(o.minimizeColor)} !important;
}

.titlebar-buttonbox .titlebar-max:hover:active,
.titlebar-buttonbox .titlebar-restore:hover:active {
    background-color: ${darken(o.maximizeColor)} !important;
}
`;
}

/**
 * Pure parser for Firefox profiles.ini. Returns resolved profile directory paths.
 *
 * @param {string} text contents of profiles.ini
 * @param {string} baseDir directory containing profiles.ini
 * @returns {string[]} absolute profile paths
 */
export function parseFirefoxProfilesIni(text, baseDir) {
    if (typeof text !== 'string' || !baseDir)
        return [];
    const profiles = [];
    let current = null;

    const flush = () => {
        if (!current?.path)
            return;
        const full = current.isRelative
            ? `${baseDir.replace(/\/+$/, '')}/${current.path.replace(/^\/+/, '')}`
            : current.path;
        if (!profiles.includes(full))
            profiles.push(full);
    };

    for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.trim();
        if (line.startsWith('[') && line.endsWith(']')) {
            flush();
            current = /^\[Profile\d*\]$/i.test(line) ? {path: '', isRelative: true} : null;
            continue;
        }
        if (!current)
            continue;
        const eq = line.indexOf('=');
        if (eq < 0)
            continue;
        const key = line.slice(0, eq).trim().toLowerCase();
        const val = line.slice(eq + 1).trim();
        if (key === 'path')
            current.path = val;
        else if (key === 'isrelative')
            current.isRelative = val !== '0';
    }
    flush();
    return profiles;
}

/**
 * Standard Firefox profile roots on Linux (native, Flatpak, Snap).
 *
 * @param {string} [homeDir] defaults to GLib.get_home_dir()
 * @returns {string[]} candidate root directories
 */
export function firefoxRoots(homeDir = GLib.get_home_dir()) {
    return [
        GLib.build_filenamev([homeDir, '.mozilla', 'firefox']),
        GLib.build_filenamev([homeDir, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox']),
        GLib.build_filenamev([homeDir, '.var', 'app', 'org.mozilla.firefox', 'config', 'mozilla', 'firefox']),
        GLib.build_filenamev([homeDir, 'snap', 'firefox', 'common', '.mozilla', 'firefox']),
    ];
}

async function discoverByInstall(homeDir, onError) {
    const found = new Map();
    for (const root of firefoxRoots(homeDir)) {
        const install = root.includes('/.var/app/') ? 'flatpak'
            : root.includes('/snap/firefox/') ? 'snap' : 'native';
        try {
            const ini = Gio.File.new_for_path(`${root}/profiles.ini`);
            // eslint-disable-next-line no-await-in-loop
            const info = await inspectFile(ini);
            if (!info.exists)
                continue;
            if (info.symlink || info.type !== Gio.FileType.REGULAR)
                throw new Error('Unsafe profiles.ini');
            // eslint-disable-next-line no-await-in-loop
            const text = await readText(ini);
            for (const path of parseFirefoxProfilesIni(text, root)) {
                if (!GLib.path_is_absolute(path))
                    continue;
                // eslint-disable-next-line no-await-in-loop
                const profile = await inspectFile(Gio.File.new_for_path(path));
                if (profile.exists && profile.type === Gio.FileType.DIRECTORY && !profile.symlink)
                    found.set(path, install);
            }
        } catch (e) {
            onError?.(install);
            console.error('Traffic lights: cannot inspect Firefox profiles', e);
        }
    }
    return found;
}

export async function discoverFirefoxProfiles(homeDir = GLib.get_home_dir()) {
    return [...(await discoverByInstall(homeDir)).keys()];
}

// Do not turn on arbitrary custom browser CSS or edit Firefox's own prefs.js.
// A user.js override takes precedence on the next Firefox startup.
async function stylesEnabled(dir) {
    for (const name of ['user.js', 'prefs.js']) {
        const file = Gio.File.new_for_path(`${dir}/${name}`);
        // eslint-disable-next-line no-await-in-loop
        const info = await inspectFile(file);
        if (!info.exists)
            continue;
        if (info.symlink || info.type !== Gio.FileType.REGULAR)
            return false;
        // eslint-disable-next-line no-await-in-loop
        const text = await readText(file);
        const pref = /^\s*user_pref\(\s*"toolkit\.legacyUserProfileCustomizations\.stylesheets"\s*,\s*(true|false)\s*\);/gm;
        const last = [...text.matchAll(pref)].at(-1);
        if (last)
            return last[1] === 'true';
    }
    return false;
}

// Persist each successful change immediately. Skipped or inaccessible files
// stay in the cleanup list for a later retry, including legacy user.js blocks.
export async function syncFirefox(settings, options, active = () => true, home = GLib.get_home_dir()) {
    const managed = new Set(settings.get_strv('managed-firefox-files'));
    const created = new Set(settings.get_strv('created-css-files'));
    const failed = new Set();
    const ready = new Set();
    const profiles = options && active()
        ? await discoverByInstall(home, kind => failed.add(kind)) : new Map();
    const wanted = new Set([...profiles.keys()].map(dir => `${dir}/chrome/userChrome.css`));
    function save() {
        settings.set_strv('managed-firefox-files', [...managed]);
        settings.set_strv('created-css-files', [...created]);
    }
    for (const path of managed) {
        if (!active())
            return [];
        if (wanted.has(path))
            continue;
        const legacy = path.endsWith('/user.js');
        if (!legacy && !path.endsWith('/chrome/userChrome.css'))
            continue;
        // eslint-disable-next-line no-await-in-loop
        const result = await tryEdit(path, () => clearBlock(path, {
            deleteIfEmpty: created.has(path),
            ...(legacy ? {begin: USER_JS_BEGIN, end: USER_JS_END} : {}),
        }, active));
        if (result) {
            managed.delete(path);
            created.delete(path);
            save();
        }
    }
    for (const [dir, kind] of profiles) {
        if (!active())
            return [];
        const path = `${dir}/chrome/userChrome.css`;
        // eslint-disable-next-line no-await-in-loop
        const result = await tryEdit(path, () => applyBlock(path, buildFirefoxCss(options), undefined, active));
        if (!result) {
            failed.add(kind);
            continue;
        }
        managed.add(path);
        if (result.created)
            created.add(path);
        else if (result.unowned)
            created.delete(path);
        save();
        try {
            // eslint-disable-next-line no-await-in-loop
            if (await stylesEnabled(dir))
                ready.add(kind);
            else
                failed.add(kind);
        } catch {
            failed.add(kind);
        }
    }
    return [...ready].filter(kind => !failed.has(kind));
}
