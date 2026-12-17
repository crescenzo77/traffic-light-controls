// SPDX-License-Identifier: GPL-2.0-or-later
//
// Built-in per-application geometry presets and user rule serialization for
// the Pro compositor overlay engine. Pure JS (no GI imports).

import {clampInt, isHexColor} from './css.js';

export const RULE_LIMITS = Object.freeze({
    offsetX: [0, 64],
    offsetY: [0, 48],
    coverWidth: [64, 200],
    coverHeight: [20, 52],
    eraseWidth: [60, 240],
    eraseHeight: [20, 56],
    eraseOffsetX: [0, 64],
    eraseOffsetY: [0, 48],
});

export const VALID_APP_MODES = new Set(['auto', 'force', 'off']);
export const VALID_CORNERS = new Set(['auto', 'left', 'right']);
export const VALID_MASK_MODES = new Set(['auto', 'pill', 'custom', 'transparent']);

/**
 * Built-in presets calibrated for major non-GTK / custom-CSD apps on GNOME.
 *
 * Apps that obey GNOME's button-layout (Chrome, Qt QAdwaitaDecorations) place
 * their old buttons on the top-left, so the left traffic-light overlay covers
 * them directly.
 *
 * Electron apps using titleBarStyle:"hidden" + titleBarOverlay or custom HTML
 * frames (T3 Code, ChatGPT/Codex, Discord, Element, VS Code, etc.) keep their
 * old min/max/close buttons on the top-right. For those apps we place macOS
 * traffic lights on the top-left AND enable `eraseOpposite: true` to paint an
 * independently auto-sampled cover patch over the old top-right buttons.
 */
export const BUILTIN_PRESETS = Object.freeze({
    // Chromium family: obeys GNOME button-layout (left), ~40px tabstrip.
    'google-chrome': {
        label: 'Google Chrome',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'chromium': {
        label: 'Chromium',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'chromium-browser': {
        label: 'Chromium',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'brave-browser': {
        label: 'Brave Browser',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'microsoft-edge': {
        label: 'Microsoft Edge',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'vivaldi-stable': {
        label: 'Vivaldi',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        maximizedOffsetY: 2,
        coverWidth: 106,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },

    // Electron apps using titleBarStyle: "hidden" + titleBarOverlay (WCO).
    // Linux Electron WCO draws min/max/close (~138px wide) on the TOP-RIGHT.
    't3code': {
        label: 'T3 Code',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        maximizedOffsetY: 4,
        coverWidth: 74,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 146,
        eraseHeight: 38,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    't3-code': {
        label: 'T3 Code',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        maximizedOffsetY: 4,
        coverWidth: 74,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 146,
        eraseHeight: 38,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'chatgpt': {
        label: 'ChatGPT / Codex',
        corner: 'left',
        offsetX: 8,
        offsetY: 3,
        maximizedOffsetY: 3,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 146,
        eraseHeight: 34,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'codex': {
        label: 'Codex',
        corner: 'left',
        offsetX: 8,
        offsetY: 3,
        maximizedOffsetY: 3,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 146,
        eraseHeight: 34,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },

    // Electron / custom-CSD apps with top-right HTML window buttons.
    'discord': {
        label: 'Discord',
        corner: 'left',
        offsetX: 8,
        offsetY: 3,
        coverWidth: 74,
        coverHeight: 28,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 132,
        eraseHeight: 30,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'element': {
        label: 'Element',
        corner: 'left',
        offsetX: 8,
        offsetY: 3,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 144,
        eraseHeight: 34,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'todoist': {
        label: 'Todoist',
        corner: 'left',
        offsetX: 8,
        offsetY: 3,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 144,
        eraseHeight: 34,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'code': {
        label: 'VS Code',
        corner: 'right',
        offsetX: 2,
        offsetY: 2,
        coverWidth: 142,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'cursor': {
        label: 'Cursor',
        corner: 'right',
        offsetX: 2,
        offsetY: 2,
        coverWidth: 142,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'antigravity': {
        label: 'Antigravity',
        corner: 'right',
        offsetX: 2,
        offsetY: 2,
        coverWidth: 142,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'slack': {
        label: 'Slack',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 144,
        eraseHeight: 36,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'spotify': {
        label: 'Spotify',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 144,
        eraseHeight: 36,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'obsidian': {
        label: 'Obsidian',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 144,
        eraseHeight: 36,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },
    'onlyoffice': {
        label: 'ONLYOFFICE',
        corner: 'right',
        offsetX: 2,
        offsetY: 2,
        coverWidth: 138,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },

    // Qt Wayland (QAdwaitaDecorations): obeys button-layout (left), 38px headerbar.
    'vlc': {
        label: 'VLC',
        corner: 'left',
        offsetX: 6,
        offsetY: 4,
        coverWidth: 108,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'qbittorrent': {
        label: 'qBittorrent',
        corner: 'left',
        offsetX: 6,
        offsetY: 4,
        coverWidth: 108,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'moonlight': {
        label: 'Moonlight',
        corner: 'left',
        offsetX: 6,
        offsetY: 4,
        coverWidth: 108,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'telegram-desktop': {
        label: 'Telegram',
        corner: 'left',
        offsetX: 6,
        offsetY: 4,
        coverWidth: 108,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: false,
    },
    'zoom': {
        label: 'Zoom',
        corner: 'left',
        offsetX: 8,
        offsetY: 4,
        coverWidth: 74,
        coverHeight: 30,
        maskMode: 'auto',
        eraseOpposite: true,
        eraseWidth: 132,
        eraseHeight: 34,
        eraseOffsetX: 1,
        eraseOffsetY: 1,
    },

    // Firefox fallback (used only when native userChrome.css adapter is off).
    'firefox': {
        label: 'Firefox',
        corner: 'left',
        offsetX: 4,
        offsetY: 4,
        coverWidth: 108,
        coverHeight: 32,
        maskMode: 'auto',
        eraseOpposite: false,
    },
});

export function normalizeAppKey(raw) {
    if (typeof raw !== 'string')
        return '';
    return raw.trim().toLowerCase().replace(/\.desktop$/, '');
}

export function findBuiltinPreset(candidates = []) {
    const keys = candidates.map(normalizeAppKey).filter(Boolean);
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(BUILTIN_PRESETS, key))
            return {key, preset: BUILTIN_PRESETS[key]};
        const tail = key.includes('.') ? key.split('.').at(-1) : '';
        if (tail && Object.prototype.hasOwnProperty.call(BUILTIN_PRESETS, tail))
            return {key: tail, preset: BUILTIN_PRESETS[tail]};
    }
    for (const key of keys) {
        if (key.includes('chrome'))
            return {key: 'google-chrome', preset: BUILTIN_PRESETS['google-chrome']};
        if (key.includes('t3code') || key.includes('t3-code'))
            return {key: 't3code', preset: BUILTIN_PRESETS['t3code']};
        if (key.includes('chatgpt') || key.includes('codex'))
            return {key: 'chatgpt', preset: BUILTIN_PRESETS['chatgpt']};
        if (key.includes('discord'))
            return {key: 'discord', preset: BUILTIN_PRESETS['discord']};
        if (key.includes('firefox'))
            return {key: 'firefox', preset: BUILTIN_PRESETS['firefox']};
        if (key.includes('onlyoffice'))
            return {key: 'onlyoffice', preset: BUILTIN_PRESETS['onlyoffice']};
        if (key.includes('telegram'))
            return {key: 'telegram-desktop', preset: BUILTIN_PRESETS['telegram-desktop']};
        if (key.includes('riot') || key.includes('element'))
            return {key: 'element', preset: BUILTIN_PRESETS['element']};
    }
    return null;
}

export function sanitizeAppRule(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return {};
    const out = {};
    if (VALID_APP_MODES.has(raw.mode))
        out.mode = raw.mode;
    if (VALID_CORNERS.has(raw.corner))
        out.corner = raw.corner;
    if (VALID_MASK_MODES.has(raw.maskMode))
        out.maskMode = raw.maskMode;
    if (isHexColor(raw.maskColor))
        out.maskColor = raw.maskColor.toUpperCase();
    if (typeof raw.eraseOpposite === 'boolean')
        out.eraseOpposite = raw.eraseOpposite;
    for (const field of [
        'offsetX', 'offsetY', 'coverWidth', 'coverHeight',
        'eraseWidth', 'eraseHeight', 'eraseOffsetX', 'eraseOffsetY',
    ]) {
        if (Number.isFinite(raw[field]))
            out[field] = clampInt(raw[field], RULE_LIMITS[field], RULE_LIMITS[field][0]);
    }
    if (Number.isFinite(raw.maximizedOffsetY))
        out.maximizedOffsetY = clampInt(raw.maximizedOffsetY, RULE_LIMITS.offsetY, 0);
    return out;
}

export function parseAppRules(jsonText) {
    if (typeof jsonText !== 'string' || jsonText.trim() === '')
        return {};
    try {
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return {};
        const out = {};
        for (const [rawKey, rawRule] of Object.entries(parsed)) {
            const key = normalizeAppKey(rawKey);
            if (!key || key.length > 128)
                continue;
            const clean = sanitizeAppRule(rawRule);
            if (Object.keys(clean).length > 0)
                out[key] = clean;
        }
        return out;
    } catch {
        return {};
    }
}

export function serializeAppRules(rules) {
    const clean = {};
    for (const key of Object.keys(rules ?? {}).sort()) {
        const norm = normalizeAppKey(key);
        if (!norm)
            continue;
        const sanitized = sanitizeAppRule(rules[key]);
        if (Object.keys(sanitized).length > 0)
            clean[norm] = sanitized;
    }
    return JSON.stringify(clean);
}
