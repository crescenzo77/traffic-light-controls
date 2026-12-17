// SPDX-License-Identifier: GPL-2.0-or-later
//
// Decides when to write org.gnome.desktop.wm.preferences button-layout and what
// to restore later. Pure functions, so the rules can be tested without a session.

export const DEFAULT_LAYOUT = 'close,minimize,maximize:';

const TOKENS = new Set(['close', 'minimize', 'maximize', 'appmenu', 'icon', 'spacer']);

/**
 * Accepts the "left:right" format GNOME uses, with known button names only.
 *
 * @param {string} layout candidate
 * @returns {boolean} valid
 */
export function isValidLayout(layout) {
    if (typeof layout !== 'string')
        return false;
    const sides = layout.split(':');
    if (sides.length !== 2)
        return false;
    return sides.every(side => side === '' ||
        side.split(',').every(token => TOKENS.has(token)));
}

/**
 * State kept in the extension's own settings:
 *   saved   - the layout the user had before we first wrote ours
 *   applied - the layout we last wrote
 *
 * @typedef {{valid: boolean, saved: string, applied: string}} LayoutState
 */

/**
 * @param {{current: string, desired: string, state: LayoutState}} input values
 * @returns {{write: string|null, state: LayoutState}} what to write, new state
 */
export function planApply({current, desired, state}) {
    if (current === desired) {
        // Nothing to write. Keep any saved value, and record that this value
        // is ours only if we wrote it before.
        return {write: null, state: {...state, applied: state.valid ? desired : state.applied}};
    }
    // The current value is the user's choice unless it is the one we wrote.
    const ours = state.valid && current === state.applied;
    return {
        write: desired,
        state: {valid: true, saved: ours ? state.saved : current, applied: desired},
    };
}

/**
 * @param {{current: string, state: LayoutState}} input values
 * @returns {{write: string|null, state: LayoutState}} what to write, new state
 */
export function planRestore({current, state}) {
    const cleared = {valid: false, saved: '', applied: ''};
    if (!state.valid)
        return {write: null, state: cleared};
    // If the user changed the layout since we wrote it, keep their choice.
    if (current !== state.applied)
        return {write: null, state: cleared};
    return {write: state.saved, state: cleared};
}
