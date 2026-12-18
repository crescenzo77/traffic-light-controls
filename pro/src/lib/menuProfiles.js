// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pure menu helpers:
//   - Responsive top-panel width planner (guarantees zero panel displacement)
//   - Real GTK GAction categorizer (maps org.gtk.Actions into clean menus)
//   - Built-in, clearly labeled shortcut profiles for apps without D-Bus menus
//
// Pure JS (no GI imports) so every rule can be unit tested directly.

import {normalizeAppKey} from './presets.js';

/**
 * Plans how the top-panel app menu fits into the free gap between the
 * workspace indicator and the centered clock without ever displacing either.
 *
 * @param {object} params
 * @param {number[]} params.itemWidths natural pixel width of each top-level button (index 0 = App Name)
 * @param {number} params.availableWidth free horizontal pixels available
 * @param {number} params.compactWidth width of the single collapsed "<App> ▾" button
 * @param {number} [params.overflowButtonWidth] width of the "⋯" overflow button
 * @param {boolean} [params.forceCompact] user preference to stay in compact mode
 * @returns {{mode: 'full'|'overflow'|'compact'|'hidden', visibleCount: number, overflowCount: number}}
 */
export function planPanelBarLayout({
    itemWidths = [],
    availableWidth = 0,
    compactWidth = 110,
    overflowButtonWidth = 34,
    forceCompact = false,
}) {
    if (availableWidth <= 0 || itemWidths.length === 0)
        return {mode: 'hidden', visibleCount: 0, overflowCount: 0};

    if (forceCompact) {
        return compactWidth <= availableWidth
            ? {mode: 'compact', visibleCount: 1, overflowCount: Math.max(0, itemWidths.length - 1)}
            : {mode: 'hidden', visibleCount: 0, overflowCount: 0};
    }

    const total = itemWidths.reduce((a, b) => a + b, 0);
    if (total <= availableWidth)
        return {mode: 'full', visibleCount: itemWidths.length, overflowCount: 0};

    // Try showing App Name + as many top-level menus as fit alongside the overflow "⋯" button.
    let used = 0;
    let fit = 0;
    for (let i = 0; i < itemWidths.length; i++) {
        const w = itemWidths[i];
        const needsOverflow = i < itemWidths.length - 1;
        const limit = needsOverflow ? availableWidth - overflowButtonWidth : availableWidth;
        if (used + w <= limit) {
            used += w;
            fit++;
        } else {
            break;
        }
    }

    // Only use overflow bar if at least App Name + 1 menu fit cleanly.
    if (fit >= 2)
        return {mode: 'overflow', visibleCount: fit, overflowCount: itemWidths.length - fit};

    if (compactWidth <= availableWidth)
        return {mode: 'compact', visibleCount: 1, overflowCount: Math.max(0, itemWidths.length - 1)};

    return {mode: 'hidden', visibleCount: 0, overflowCount: 0};
}

/**
 * Strips GTK/Qt mnemonic underscores ("_File" -> "File", "A__B" -> "A_B").
 *
 * @param {string} label raw mnemonic label
 * @returns {string} clean display label
 */
export function stripMnemonic(label) {
    if (typeof label !== 'string')
        return '';
    return label
        .replace(/__|_/g, match => match === '__' ? '_' : '')
        .trim();
}

// Known parameterless GAction mappings for modern GTK 4 / libadwaita apps.
const ACTION_CATALOG = Object.freeze({
    // App-level actions
    'app.preferences': {menu: 'App', label: 'Settings…', order: 10},
    'app.prefs': {menu: 'App', label: 'Settings…', order: 10},
    'app.settings': {menu: 'App', label: 'Settings…', order: 10},
    'app.shortcuts': {menu: 'App', label: 'Keyboard Shortcuts', order: 20},
    'app.help': {menu: 'App', label: 'Help', order: 30},
    'app.about': {menu: 'App', label: 'About', order: 40},
    'app.quit': {menu: 'App', label: 'Quit', order: 90},

    // File actions
    'app.new-window': {menu: 'File', label: 'New Window', order: 10},
    'win.new-window': {menu: 'File', label: 'New Window', order: 10},
    'app.new-tab': {menu: 'File', label: 'New Tab', order: 15},
    'win.new-tab': {menu: 'File', label: 'New Tab', order: 15},
    'win.new-document': {menu: 'File', label: 'New Document', order: 16},
    'win.new-folder': {menu: 'File', label: 'New Folder…', order: 18},
    'win.open': {menu: 'File', label: 'Open…', order: 20},
    'win.save': {menu: 'File', label: 'Save', order: 30},
    'win.save-as': {menu: 'File', label: 'Save As…', order: 31},
    'win.print': {menu: 'File', label: 'Print…', order: 40},
    'win.close-tab': {menu: 'File', label: 'Close Tab', order: 80},
    'win.close': {menu: 'File', label: 'Close Window', order: 85},

    // Edit actions
    'win.undo': {menu: 'Edit', label: 'Undo', order: 10},
    'win.redo': {menu: 'Edit', label: 'Redo', order: 12},
    'win.cut': {menu: 'Edit', label: 'Cut', order: 20},
    'win.copy': {menu: 'Edit', label: 'Copy', order: 22},
    'win.paste': {menu: 'Edit', label: 'Paste', order: 24},
    'win.select-all': {menu: 'Edit', label: 'Select All', order: 30},
    'win.find': {menu: 'Edit', label: 'Find…', order: 40},
    'win.search': {menu: 'Edit', label: 'Search…', order: 40},
    'win.replace': {menu: 'Edit', label: 'Find and Replace…', order: 42},
    'win.preferences': {menu: 'App', label: 'Settings…', order: 10},
    'app.edit-profile': {menu: 'Edit', label: 'Edit Profile…', order: 50},

    // View actions
    'win.zoom-in': {menu: 'View', label: 'Zoom In', order: 10},
    'win.zoom-out': {menu: 'View', label: 'Zoom Out', order: 12},
    'win.zoom-normal': {menu: 'View', label: 'Actual Size', order: 14},
    'win.zoom-default': {menu: 'View', label: 'Actual Size', order: 14},
    'win.show-hidden-files': {menu: 'View', label: 'Show Hidden Files', order: 20},
    'win.reload': {menu: 'View', label: 'Reload', order: 30},
    'win.refresh': {menu: 'View', label: 'Refresh', order: 30},
    'win.fullscreen': {menu: 'View', label: 'Fullscreen', order: 50},
    'win.show-sidebar': {menu: 'View', label: 'Show Sidebar', order: 25},
    'win.toggle-sidebar': {menu: 'View', label: 'Toggle Sidebar', order: 25},
});

/**
 * Converts live org.gtk.Actions descriptions into structured menu sections.
 * Skips actions that require non-empty parameters so every shown command can
 * be invoked reliably without guessing arguments.
 *
 * @param {Array<{prefix: 'app'|'win', name: string, enabled: boolean, paramType: string, state: boolean|null}>} actions
 * @returns {{appItems: object[], menus: Array<{title: string, items: object[]}>}}
 */
export function buildMenusFromGtkActions(actions = []) {
    const buckets = new Map([
        ['App', []],
        ['File', []],
        ['Edit', []],
        ['View', []],
    ]);
    const seenLabels = new Set();

    for (const act of actions) {
        if (!act || act.paramType)
            continue;
        const full = `${act.prefix}.${act.name}`;
        const spec = ACTION_CATALOG[full];
        if (!spec)
            continue;
        const dedupeKey = `${spec.menu}:${spec.label}`;
        if (seenLabels.has(dedupeKey))
            continue;
        seenLabels.add(dedupeKey);
        buckets.get(spec.menu).push({
            kind: 'gtk-action',
            label: spec.label,
            prefix: act.prefix,
            actionName: act.name,
            enabled: act.enabled !== false,
            checked: typeof act.state === 'boolean' ? act.state : null,
            order: spec.order,
        });
    }

    for (const list of buckets.values())
        list.sort((a, b) => a.order - b.order);

    const menus = [];
    for (const title of ['File', 'Edit', 'View']) {
        const items = buckets.get(title);
        if (items.length > 0)
            menus.push({title, items});
    }

    return {appItems: buckets.get('App'), menus};
}

// Helper for concise shortcut items: keys are Clutter keyval names.
const sc = (label, accel, keys) => ({kind: 'shortcut', label, accel, keys});
const sep = () => ({kind: 'separator'});

const STANDARD_EDIT = [
    sc('Undo', 'Ctrl+Z', ['Control_L', 'z']),
    sc('Redo', 'Ctrl+Shift+Z', ['Control_L', 'Shift_L', 'z']),
    sep(),
    sc('Cut', 'Ctrl+X', ['Control_L', 'x']),
    sc('Copy', 'Ctrl+C', ['Control_L', 'c']),
    sc('Paste', 'Ctrl+V', ['Control_L', 'v']),
    sc('Select All', 'Ctrl+A', ['Control_L', 'a']),
    sep(),
    sc('Find…', 'Ctrl+F', ['Control_L', 'f']),
];

const CHROMIUM_PROFILE = Object.freeze({
    id: 'chromium',
    label: 'Chromium / Chrome',
    appItems: [
        sc('Settings…', 'Alt+F', ['Alt_L', 'f']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Tab', 'Ctrl+T', ['Control_L', 't']),
                sc('New Window', 'Ctrl+N', ['Control_L', 'n']),
                sc('New Incognito Window', 'Ctrl+Shift+N', ['Control_L', 'Shift_L', 'n']),
                sc('Reopen Closed Tab', 'Ctrl+Shift+T', ['Control_L', 'Shift_L', 't']),
                sep(),
                sc('Open File…', 'Ctrl+O', ['Control_L', 'o']),
                sc('Save Page As…', 'Ctrl+S', ['Control_L', 's']),
                sc('Print…', 'Ctrl+P', ['Control_L', 'p']),
                sep(),
                sc('Close Tab', 'Ctrl+W', ['Control_L', 'w']),
            ],
        },
        {title: 'Edit', items: STANDARD_EDIT},
        {
            title: 'View',
            items: [
                sc('Reload Page', 'Ctrl+R', ['Control_L', 'r']),
                sc('Hard Reload', 'Ctrl+Shift+R', ['Control_L', 'Shift_L', 'r']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
                sep(),
                sc('Developer Tools', 'Ctrl+Shift+I', ['Control_L', 'Shift_L', 'i']),
            ],
        },
        {
            title: 'History',
            items: [
                sc('Back', 'Alt+←', ['Alt_L', 'Left']),
                sc('Forward', 'Alt+→', ['Alt_L', 'Right']),
                sep(),
                sc('Show Full History', 'Ctrl+H', ['Control_L', 'h']),
                sc('Downloads', 'Ctrl+J', ['Control_L', 'j']),
                sc('Bookmark Manager', 'Ctrl+Shift+O', ['Control_L', 'Shift_L', 'o']),
            ],
        },
    ],
});

const FIREFOX_PROFILE = Object.freeze({
    id: 'firefox',
    label: 'Firefox',
    appItems: [],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Tab', 'Ctrl+T', ['Control_L', 't']),
                sc('New Window', 'Ctrl+N', ['Control_L', 'n']),
                sc('New Private Window', 'Ctrl+Shift+P', ['Control_L', 'Shift_L', 'p']),
                sc('Reopen Closed Tab', 'Ctrl+Shift+T', ['Control_L', 'Shift_L', 't']),
                sep(),
                sc('Save Page As…', 'Ctrl+S', ['Control_L', 's']),
                sc('Print…', 'Ctrl+P', ['Control_L', 'p']),
                sep(),
                sc('Close Tab', 'Ctrl+W', ['Control_L', 'w']),
            ],
        },
        {title: 'Edit', items: STANDARD_EDIT},
        {
            title: 'View',
            items: [
                sc('Reload', 'Ctrl+R', ['Control_L', 'r']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
                sep(),
                sc('Bookmarks Sidebar', 'Ctrl+B', ['Control_L', 'b']),
                sc('Web Developer Tools', 'Ctrl+Shift+I', ['Control_L', 'Shift_L', 'i']),
            ],
        },
        {
            title: 'History',
            items: [
                sc('Back', 'Alt+←', ['Alt_L', 'Left']),
                sc('Forward', 'Alt+→', ['Alt_L', 'Right']),
                sep(),
                sc('History Sidebar', 'Ctrl+H', ['Control_L', 'h']),
                sc('Downloads', 'Ctrl+Shift+Y', ['Control_L', 'Shift_L', 'y']),
            ],
        },
    ],
});

const T3CODE_PROFILE = Object.freeze({
    id: 't3code',
    label: 'T3 Code',
    appItems: [
        sc('Settings…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Thread', 'Ctrl+N', ['Control_L', 'n']),
                sc('Command Palette…', 'Ctrl+K', ['Control_L', 'k']),
                sep(),
                sc('Close Window', 'Ctrl+W', ['Control_L', 'w']),
            ],
        },
        {title: 'Edit', items: STANDARD_EDIT},
        {
            title: 'View',
            items: [
                sc('Toggle Sidebar', 'Ctrl+B', ['Control_L', 'b']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
                sep(),
                sc('Reload', 'Ctrl+R', ['Control_L', 'r']),
                sc('Developer Tools', 'Ctrl+Shift+I', ['Control_L', 'Shift_L', 'i']),
            ],
        },
    ],
});

const CHATGPT_PROFILE = Object.freeze({
    id: 'chatgpt',
    label: 'ChatGPT / Codex',
    appItems: [
        sc('Settings…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Chat / Thread', 'Ctrl+Shift+O', ['Control_L', 'Shift_L', 'o']),
                sc('New Window', 'Ctrl+N', ['Control_L', 'n']),
                sc('Search Chats…', 'Ctrl+K', ['Control_L', 'k']),
            ],
        },
        {title: 'Edit', items: STANDARD_EDIT},
        {
            title: 'View',
            items: [
                sc('Toggle Sidebar', 'Ctrl+Shift+S', ['Control_L', 'Shift_L', 's']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
                sep(),
                sc('Reload', 'Ctrl+R', ['Control_L', 'r']),
            ],
        },
    ],
});

const VSCODE_PROFILE = Object.freeze({
    id: 'vscode',
    label: 'VS Code / Editor',
    appItems: [
        sc('Settings…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New File', 'Ctrl+N', ['Control_L', 'n']),
                sc('New Window', 'Ctrl+Shift+N', ['Control_L', 'Shift_L', 'n']),
                sc('Open File…', 'Ctrl+O', ['Control_L', 'o']),
                sep(),
                sc('Save', 'Ctrl+S', ['Control_L', 's']),
                sc('Save As…', 'Ctrl+Shift+S', ['Control_L', 'Shift_L', 's']),
                sep(),
                sc('Close Editor', 'Ctrl+W', ['Control_L', 'w']),
            ],
        },
        {
            title: 'Edit',
            items: [
                ...STANDARD_EDIT,
                sc('Replace…', 'Ctrl+H', ['Control_L', 'h']),
                sc('Find in Files…', 'Ctrl+Shift+F', ['Control_L', 'Shift_L', 'f']),
            ],
        },
        {
            title: 'View',
            items: [
                sc('Command Palette…', 'Ctrl+Shift+P', ['Control_L', 'Shift_L', 'p']),
                sc('Toggle Sidebar', 'Ctrl+B', ['Control_L', 'b']),
                sc('Toggle Terminal', 'Ctrl+`', ['Control_L', 'grave']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Reset Zoom', 'Ctrl+Numpad 0', ['Control_L', 'KP_0']),
            ],
        },
        {
            title: 'Go',
            items: [
                sc('Go to File…', 'Ctrl+P', ['Control_L', 'p']),
                sc('Go to Symbol…', 'Ctrl+Shift+O', ['Control_L', 'Shift_L', 'o']),
                sc('Go to Line…', 'Ctrl+G', ['Control_L', 'g']),
            ],
        },
    ],
});

const TERMINAL_PROFILE = Object.freeze({
    id: 'terminal',
    label: 'Terminal',
    appItems: [
        sc('Preferences…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Tab', 'Ctrl+Shift+T', ['Control_L', 'Shift_L', 't']),
                sc('New Window', 'Ctrl+Shift+N', ['Control_L', 'Shift_L', 'n']),
                sep(),
                sc('Close Tab', 'Ctrl+Shift+W', ['Control_L', 'Shift_L', 'w']),
            ],
        },
        {
            title: 'Edit',
            items: [
                sc('Copy', 'Ctrl+Shift+C', ['Control_L', 'Shift_L', 'c']),
                sc('Paste', 'Ctrl+Shift+V', ['Control_L', 'Shift_L', 'v']),
                sep(),
                sc('Find…', 'Ctrl+Shift+F', ['Control_L', 'Shift_L', 'f']),
            ],
        },
        {
            title: 'View',
            items: [
                sc('Zoom In', 'Ctrl++', ['Control_L', 'plus']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
            ],
        },
    ],
});

const FILES_PROFILE = Object.freeze({
    id: 'files',
    label: 'Files',
    appItems: [
        sc('Preferences…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'File',
            items: [
                sc('New Window', 'Ctrl+N', ['Control_L', 'n']),
                sc('New Tab', 'Ctrl+T', ['Control_L', 't']),
                sc('New Folder…', 'Ctrl+Shift+N', ['Control_L', 'Shift_L', 'n']),
                sep(),
                sc('Properties', 'Alt+Return', ['Alt_L', 'Return']),
                sc('Close Tab', 'Ctrl+W', ['Control_L', 'w']),
            ],
        },
        {title: 'Edit', items: STANDARD_EDIT},
        {
            title: 'View',
            items: [
                sc('Show Hidden Files', 'Ctrl+H', ['Control_L', 'h']),
                sc('Reload', 'Ctrl+R', ['Control_L', 'r']),
                sep(),
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
            ],
        },
    ],
});

const CHAT_PROFILE = Object.freeze({
    id: 'chat',
    label: 'Messaging App',
    appItems: [
        sc('Settings…', 'Ctrl+,', ['Control_L', 'comma']),
    ],
    menus: [
        {
            title: 'Edit',
            items: [
                ...STANDARD_EDIT,
                sc('Quick Switcher…', 'Ctrl+K', ['Control_L', 'k']),
            ],
        },
        {
            title: 'View',
            items: [
                sc('Zoom In', 'Ctrl++', ['Control_L', 'equal']),
                sc('Zoom Out', 'Ctrl+-', ['Control_L', 'minus']),
                sc('Actual Size', 'Ctrl+0', ['Control_L', '0']),
                sep(),
                sc('Reload', 'Ctrl+R', ['Control_L', 'r']),
            ],
        },
    ],
});

const PROFILE_MATCHERS = [
    [/(^|\.)(google-chrome(-stable|-beta|-unstable)?|chrome|chromium(-browser)?|brave(-browser)?|microsoft-edge(-stable)?|vivaldi(-stable)?)$/, CHROMIUM_PROFILE],
    [/(^|\.)(firefox(-esr|-bin)?|librewolf|floorp|waterfox|zen)$/, FIREFOX_PROFILE],
    [/(^|\.)(t3code|t3-code)$/, T3CODE_PROFILE],
    [/(^|\.)(chatgpt|codex)$/, CHATGPT_PROFILE],
    [/(^|\.)(code|cursor|antigravity|codium|zed)$/, VSCODE_PROFILE],
    [/(^|\.)(ptyxis|gnome-terminal(-server)?|kgx|console|alacritty|kitty|ghostty|wezterm|tilix)$/, TERMINAL_PROFILE],
    [/(^|\.)(nautilus|files)$/, FILES_PROFILE],
    [/(^|\.)(discord|element|riot|slack|telegram(-desktop)?|todoist)$/, CHAT_PROFILE],
];

/**
 * Looks up a built-in shortcut profile for a window's app identifiers.
 * Returns null for unrecognized apps so we never show guesses.
 *
 * @param {string[]} candidates wmClass, wmClassInstance, gtkApplicationId, sandboxedAppId
 * @returns {object|null}
 */
export function findShortcutProfile(candidates = []) {
    const keys = candidates.map(normalizeAppKey).filter(Boolean);
    for (const key of keys) {
        for (const [re, profile] of PROFILE_MATCHERS) {
            if (re.test(key))
                return profile;
        }
    }
    return null;
}
