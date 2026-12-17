// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pure layout rules for the menu bar on every monitor (see secondaryPanels.js).
// No Shell imports, so the unit tests can load this module.

// Opacity of a bar on a monitor without the focused window (~60%).
export const INACTIVE_OPACITY = 153;
// Room kept free on each side of the centered clock.
const CLOCK_GAP_PX = 16;
// Left margin of the menu strip (matches .tlc-pro-menubar in stylesheet.css).
const MENU_MARGIN_PX = 4;

/**
 * Pure helper: width left for menus on a secondary bar, from the bar width and
 * the clock's natural width. Menus run from the left edge to just before the
 * centered clock.
 *
 * @param {number} barWidth bar width in pixels
 * @param {number} clockWidth clock natural width in pixels
 * @returns {number} usable width in pixels, never negative
 */
export function secondaryMenuWidth(barWidth, clockWidth) {
    const free = barWidth / 2 - clockWidth / 2 - CLOCK_GAP_PX - MENU_MARGIN_PX;
    return Math.max(0, Math.floor(free));
}

/**
 * Pure helper: which monitors get a secondary bar.
 *
 * @param {Array<{index: number}>} monitors all monitors
 * @param {number} primaryIndex index of the primary monitor
 * @returns {number[]} monitor indices other than the primary
 */
export function secondaryMonitorIndices(monitors, primaryIndex) {
    return monitors.map(m => m.index).filter(i => i !== primaryIndex);
}

/**
 * Pure helper: the monitor whose bar is shown at full strength.
 *
 * @param {number|null} focusMonitor monitor of the focused window, or null
 * @param {number} primaryIndex index of the primary monitor
 * @returns {number} monitor index
 */
export function activeMonitorIndex(focusMonitor, primaryIndex) {
    return Number.isInteger(focusMonitor) && focusMonitor >= 0 ? focusMonitor : primaryIndex;
}
