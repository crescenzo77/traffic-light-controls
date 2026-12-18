// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pure window classification and overlay geometry / sampling calculations.
// Kept GI-free so every heuristic can be thoroughly unit tested.

import {clampInt, isHexColor} from './css.js';
import {layoutSide} from './layout.js';
import {RULE_LIMITS, findBuiltinPreset, normalizeAppKey} from './presets.js';

const MIN_WINDOW_WIDTH = 220;
const MIN_WINDOW_HEIGHT = 120;

const FIREFOX_RE = /(^|\.)firefox(-esr|-bin)?$/;

/**
 * Returns the primary lookup key for a window descriptor.
 *
 * @param {object} win window metadata snapshot
 * @returns {string} canonical lowercase app key
 */
export function appKeyForWindow(win) {
    return normalizeAppKey(win.wmClass)
        || normalizeAppKey(win.wmClassInstance)
        || normalizeAppKey(win.sandboxedAppId)
        || normalizeAppKey(win.gtkApplicationId)
        || '';
}

/**
 * Finds any matching user rule across all window identifiers.
 *
 * @param {object} win window metadata snapshot
 * @param {Record<string, object>} rules parsed app rules
 * @returns {{key: string, rule: object}|null}
 */
export function findUserRule(win, rules = {}) {
    const candidates = [
        win.wmClass,
        win.wmClassInstance,
        win.sandboxedAppId,
        win.gtkApplicationId,
    ].map(normalizeAppKey).filter(Boolean);
    for (const key of candidates) {
        if (Object.prototype.hasOwnProperty.call(rules, key))
            return {key, rule: rules[key]};
    }
    return null;
}

/**
 * Classifies how a window is decorated / styled natively.
 *
 * @param {object} win window metadata snapshot
 * @param {object} adapters active native adapters ({applyGtk4, applyGtk3, applyFlatpak, applyFirefox, firefoxApplied})
 * @returns {'unsupported'|'x11-ssd'|'gtk-native'|'gtk-flatpak'|'firefox-native'|'custom-csd'}
 */
export function classifyWindow(win, adapters = {}) {
    // Only decorate normal top-level application windows.
    if (!win || win.isNormal === false || win.overrideRedirect || win.skipTaskbar)
        return 'unsupported';
    if ((win.width ?? 0) < MIN_WINDOW_WIDTH || (win.height ?? 0) < MIN_WINDOW_HEIGHT)
        return 'unsupported';

    // X11 apps with server-side decorations are framed by mutter-x11-frames
    // (GTK 4 / libadwaita), so ~/.config/gtk-4.0/gtk.css styles them natively.
    if (win.clientType === 'x11' && win.decorated)
        return adapters.applyGtk4 !== false ? 'x11-ssd' : 'custom-csd';

    // Firefox profiles styled natively via userChrome.css.
    const candidates = [win.wmClass, win.wmClassInstance, win.sandboxedAppId]
        .map(normalizeAppKey).filter(Boolean);
    const isFirefox = candidates.some(c => FIREFOX_RE.test(c));
    const sandbox = normalizeAppKey(win.sandboxedAppId);
    const install = sandbox === 'org.mozilla.firefox' ? 'flatpak'
        : sandbox === 'firefox' || sandbox.startsWith('firefox_') ? 'snap'
            : sandbox ? null : 'native';
    if (isFirefox) {
        return adapters.applyFirefox && adapters.firefoxApplied?.includes(install)
            ? 'firefox-native' : 'custom-csd';
    }

    // GTK / GApplication windows expose gtk_application_id.
    if (win.gtkApplicationId) {
        if (win.sandboxedAppId) {
            return adapters.applyFlatpak && (adapters.applyGtk4 || adapters.applyGtk3)
                ? 'gtk-flatpak'
                : 'custom-csd';
        }
        return (adapters.applyGtk4 || adapters.applyGtk3) ? 'gtk-native' : 'custom-csd';
    }

    return 'custom-csd';
}

/**
 * Decides whether a window should receive the compositor traffic-light overlay
 * and computes its resolved profile (corner, offsets, cover box, mask mode).
 *
 * @param {object} win window metadata snapshot
 * @param {object} config overlay configuration
 * @returns {{overlay: boolean, reason: string, appKey: string, profile: object|null}}
 */
export function resolveWindowOverlay(win, config = {}) {
    const appKey = appKeyForWindow(win);
    const kind = classifyWindow(win, config.adapters);
    if (kind === 'unsupported')
        return {overlay: false, reason: 'unsupported', appKey, profile: null};

    if (!config.overlayEnabled)
        return {overlay: false, reason: 'disabled', appKey, profile: null};

    const userMatch = findUserRule(win, config.appRules);
    const userMode = userMatch?.rule?.mode ?? 'auto';
    if (userMode === 'off')
        return {overlay: false, reason: 'rule-off', appKey, profile: null};

    let shouldOverlay;
    let reason;

    if (userMode === 'force') {
        shouldOverlay = true;
        reason = 'rule-force';
    } else if (config.overlayMode === 'allowlist') {
        shouldOverlay = false;
        reason = 'not-in-allowlist';
    } else if (config.overlayMode === 'all') {
        shouldOverlay = true;
        reason = 'mode-all';
    } else {
        // Auto mode: overlay windows that are not already styled natively.
        shouldOverlay = kind === 'custom-csd';
        reason = shouldOverlay ? 'auto-custom-csd' : `native-${kind}`;
    }

    if (!shouldOverlay)
        return {overlay: false, reason, appKey, profile: null};

    const presetMatch = findBuiltinPreset([
        win.wmClass,
        win.wmClassInstance,
        win.sandboxedAppId,
    ]);
    const preset = presetMatch?.preset ?? {};
    const rule = userMatch?.rule ?? {};

    const defaultSide = config.defaultCorner && config.defaultCorner !== 'auto'
        ? config.defaultCorner
        : layoutSide(config.buttonLayout);

    const rawCorner = rule.corner ?? preset.corner ?? 'auto';
    const corner = rawCorner === 'auto' ? defaultSide : rawCorner;

    const offsetX = clampInt(
        rule.offsetX ?? preset.offsetX ?? config.defaultOffsetX ?? 6,
        RULE_LIMITS.offsetX, 6);
    const offsetY = clampInt(
        rule.offsetY ?? preset.offsetY ?? config.defaultOffsetY ?? 4,
        RULE_LIMITS.offsetY, 4);
    const maximizedOffsetY = clampInt(
        rule.maximizedOffsetY ?? rule.offsetY ?? preset.maximizedOffsetY ?? offsetY,
        RULE_LIMITS.offsetY, offsetY);
    const coverWidth = clampInt(
        rule.coverWidth ?? preset.coverWidth ?? config.defaultCoverWidth ?? 104,
        RULE_LIMITS.coverWidth, 104);
    const coverHeight = clampInt(
        rule.coverHeight ?? preset.coverHeight ?? config.defaultCoverHeight ?? 30,
        RULE_LIMITS.coverHeight, 30);

    const maskMode = rule.maskMode ?? preset.maskMode ?? config.defaultMaskMode ?? 'auto';
    const maskColor = isHexColor(rule.maskColor)
        ? rule.maskColor.toUpperCase()
        : (isHexColor(config.defaultMaskColor) ? config.defaultMaskColor.toUpperCase() : '#202124');

    const eraseOpposite = typeof rule.eraseOpposite === 'boolean'
        ? rule.eraseOpposite
        : (typeof preset.eraseOpposite === 'boolean'
            ? preset.eraseOpposite
            : Boolean(config.defaultEraseOpposite));
    const eraseWidth = clampInt(
        rule.eraseWidth ?? preset.eraseWidth ?? config.defaultEraseWidth ?? 144,
        RULE_LIMITS.eraseWidth, 144);
    const eraseHeight = clampInt(
        rule.eraseHeight ?? preset.eraseHeight ?? config.defaultEraseHeight ?? 36,
        RULE_LIMITS.eraseHeight, 36);
    const eraseOffsetX = clampInt(
        rule.eraseOffsetX ?? preset.eraseOffsetX ?? 1,
        RULE_LIMITS.eraseOffsetX, 1);
    const eraseOffsetY = clampInt(
        rule.eraseOffsetY ?? preset.eraseOffsetY ?? 1,
        RULE_LIMITS.eraseOffsetY, 1);

    return {
        overlay: true,
        reason,
        appKey,
        profile: {
            corner,
            offsetX,
            offsetY,
            maximizedOffsetY,
            coverWidth,
            coverHeight,
            maskMode,
            maskColor,
            eraseOpposite,
            eraseWidth,
            eraseHeight,
            eraseOffsetX,
            eraseOffsetY,
            presetKey: presetMatch?.key ?? null,
            hasUserRule: Boolean(userMatch),
        },
    };
}

function buildSamplePoints(rect, boxX, boxY, boxW, boxH, side) {
    const sampleYTop = Math.round(rect.y + Math.max(4, Math.min(6, (boxY - rect.y) + 2)));
    const sampleYMid = Math.round(boxY + Math.floor(boxH / 2));
    const points = [];
    for (const d of [8, 18, 30, 44]) {
        const sx = side === 'right' ? boxX - d : boxX + boxW + d;
        if (sx > rect.x + 6 && sx < rect.x + rect.width - 6)
            points.push({x: sx, y: sampleYTop});
    }
    for (const d of [10, 24]) {
        const sx = side === 'right' ? boxX - d : boxX + boxW + d;
        if (sx > rect.x + 6 && sx < rect.x + rect.width - 6)
            points.push({x: sx, y: sampleYMid});
    }
    return points;
}

/**
 * Computes exact stage coordinates for the overlay box, its titlebar color
 * sample points, and (when eraseOpposite is enabled) the opposite-corner
 * native-button eraser patch and its independent color sample points.
 *
 * @param {{x: number, y: number, width: number, height: number}} rect window frame rect
 * @param {object} profile resolved overlay profile
 * @param {boolean} isMaximized whether window is currently maximized
 * @returns {{x: number, y: number, width: number, height: number, samplePoints: Array<{x: number, y: number}>, eraser: object|null}}
 */
export function computeOverlayGeometry(rect, profile, isMaximized = false) {
    const width = Math.min(profile.coverWidth, Math.max(48, Math.floor(rect.width * 0.45)));
    const height = Math.min(profile.coverHeight, Math.max(20, Math.floor(rect.height * 0.25)));
    const yOff = isMaximized ? profile.maximizedOffsetY : profile.offsetY;
    const x = profile.corner === 'right'
        ? Math.round(rect.x + rect.width - profile.offsetX - width)
        : Math.round(rect.x + profile.offsetX);
    const y = Math.round(rect.y + yOff);

    const samplePoints = buildSamplePoints(rect, x, y, width, height, profile.corner);

    let eraser = null;
    if (profile.eraseOpposite) {
        const oppSide = profile.corner === 'left' ? 'right' : 'left';
        const eW = Math.min(profile.eraseWidth ?? 144, Math.max(60, Math.floor(rect.width * 0.40)));
        const eH = Math.min(profile.eraseHeight ?? 36, Math.max(20, Math.floor(rect.height * 0.25)));
        const eOffX = profile.eraseOffsetX ?? 1;
        const eOffY = profile.eraseOffsetY ?? 1;
        const eX = oppSide === 'right'
            ? Math.round(rect.x + rect.width - eOffX - eW)
            : Math.round(rect.x + eOffX);
        const eY = Math.round(rect.y + eOffY);
        eraser = {
            side: oppSide,
            x: eX,
            y: eY,
            width: eW,
            height: eH,
            samplePoints: buildSamplePoints(rect, eX, eY, eW, eH, oppSide),
        };
    }

    return {x, y, width, height, samplePoints, eraser};
}
