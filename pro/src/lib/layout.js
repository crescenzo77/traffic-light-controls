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
 * Determines which side ('left' or 'right') holds the window controls in a
 * GNOME button-layout string.
 *
 * @param {string} layout e.g. 'close,minimize,maximize:' or ':minimize,maximize,close'
 * @returns {'left'|'right'} side
 */
export function layoutSide(layout) {
    if (typeof layout !== 'string' || !layout.includes(':'))
        return 'left';
    const [left, right] = layout.split(':');
    const control = /close|minimize|maximize/;
    if (control.test(left))
        return 'left';
    if (control.test(right))
        return 'right';
    return 'left';
}

/**
 * Extracts the ordered list of traffic-light button kinds from a button-layout
 * string for the given corner ('left' or 'right'), falling back to standard
 * macOS order (close, minimize, maximize on left; reversed on right if
 * the layout specifies right-side order).
 *
 * @param {string} layout button-layout string
 * @param {'left'|'right'} corner target corner
 * @returns {string[]} ordered subset of ['close', 'minimize', 'maximize']
 */
export function buttonOrderForCorner(layout, corner = 'left') {
    const allowed = new Set(['close', 'minimize', 'maximize']);
    if (typeof layout === 'string' && layout.includes(':')) {
        const [left, right] = layout.split(':');
        const preferred = corner === 'left' ? left : right;
        const parsed = preferred.split(',').filter(t => allowed.has(t));
        if (parsed.length > 0)
            return parsed;
    }
    return corner === 'right'
        ? ['minimize', 'maximize', 'close']
        : ['close', 'minimize', 'maximize'];
}

/**
 * @typedef {{valid: boolean, saved: string, applied: string}} LayoutState
 */

/**
 * @param {{current: string, desired: string, state: LayoutState}} input values
 * @returns {{write: string|null, state: LayoutState}} what to write, new state
 */
export function planApply({current, desired, state}) {
    if (current === desired) {
        if (state.valid && current !== state.applied)
            return {write: null, state: {valid: false, saved: '', applied: ''}};
        return {write: null, state};
    }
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
    if (current !== state.applied)
        return {write: null, state: cleared};
    return {write: state.saved, state: cleared};
}
