// SPDX-License-Identifier: GPL-2.0-or-later
//
// Native Firefox userChrome.css + user.js adapter. Discovers Firefox profiles
// across native (~/.mozilla/firefox), Flatpak and Snap locations, writes
// clearly marked blocks, and removes them cleanly on disable.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {darken, normalizeOptions} from './css.js';
import {applyBlock, clearBlock, inspectFile, readText} from './cssFiles.js';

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

export function buildFirefoxUserJs() {
    return 'user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);\n';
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
        GLib.build_filenamev([homeDir, 'snap', 'firefox', 'common', '.mozilla', 'firefox']),
    ];
}

/**
 * Discovers existing Firefox profile directories across native, Flatpak and Snap.
 *
 * @param {string} [homeDir]
 * @returns {Promise<string[]>} existing profile directory paths
 */
export async function discoverFirefoxProfiles(homeDir = GLib.get_home_dir()) {
    const found = [];
    for (const root of firefoxRoots(homeDir)) {
        const iniFile = Gio.File.new_for_path(GLib.build_filenamev([root, 'profiles.ini']));
        // eslint-disable-next-line no-await-in-loop
        const {exists, symlink} = await inspectFile(iniFile);
        if (!exists || symlink)
            continue;
        // eslint-disable-next-line no-await-in-loop
        const text = await readText(iniFile);
        for (const profPath of parseFirefoxProfilesIni(text, root)) {
            const profFile = Gio.File.new_for_path(profPath);
            // eslint-disable-next-line no-await-in-loop
            const info = await inspectFile(profFile);
            if (info.exists && !info.symlink && info.type === Gio.FileType.DIRECTORY) {
                if (!found.includes(profPath))
                    found.push(profPath);
            }
        }
    }
    return found;
}

/**
 * Writes managed userChrome.css and user.js blocks into every discovered Firefox profile.
 *
 * @param {object} options normalized style options
 * @param {string[]} createdFiles currently tracked created files
 * @param {string} [homeDir]
 * @returns {Promise<{profileCount: number, managedFiles: string[], createdFiles: string[]}>}
 */
export async function applyFirefoxProfiles(options, createdFiles = [], homeDir = GLib.get_home_dir()) {
    const profiles = await discoverFirefoxProfiles(homeDir);
    const css = buildFirefoxCss(options);
    const userJs = buildFirefoxUserJs();
    const managedFiles = [];
    let created = [...createdFiles];

    for (const dir of profiles) {
        const chromePath = GLib.build_filenamev([dir, 'chrome', 'userChrome.css']);
        const userJsPath = GLib.build_filenamev([dir, 'user.js']);

        // eslint-disable-next-line no-await-in-loop
        const cssRes = await applyBlock(chromePath, css);
        if (cssRes.status === 'written' || cssRes.status === 'unchanged') {
            managedFiles.push(chromePath);
            if (cssRes.created && !created.includes(chromePath))
                created = [...created, chromePath];
        }

        // eslint-disable-next-line no-await-in-loop
        const jsRes = await applyBlock(userJsPath, userJs, {
            begin: USER_JS_BEGIN,
            end: USER_JS_END,
        });
        if (jsRes.status === 'written' || jsRes.status === 'unchanged') {
            managedFiles.push(userJsPath);
            if (jsRes.created && !created.includes(userJsPath))
                created = [...created, userJsPath];
        }
    }

    return {profileCount: profiles.length, managedFiles, createdFiles: created};
}

/**
 * Removes managed blocks from every Firefox file previously touched.
 *
 * @param {string[]} managedFiles tracked paths
 * @param {string[]} createdFiles files created by this extension
 * @returns {Promise<{createdFiles: string[]}>}
 */
export async function clearFirefoxProfiles(managedFiles = [], createdFiles = []) {
    let created = [...createdFiles];
    for (const path of managedFiles) {
        const isUserJs = path.endsWith('/user.js');
        const opts = {
            deleteIfEmpty: created.includes(path),
            ...(isUserJs ? {begin: USER_JS_BEGIN, end: USER_JS_END} : {}),
        };
        // eslint-disable-next-line no-await-in-loop
        const res = await clearBlock(path, opts);
        if (res.deleted || res.status === 'absent')
            created = created.filter(p => p !== path);
    }
    return {createdFiles: created};
}
