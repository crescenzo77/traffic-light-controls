// SPDX-License-Identifier: GPL-2.0-or-later
// Pure logic: option validation, CSS generation, managed block, layout plans.

import {assert, assertEqual, run, test} from './harness.js';
import {
    BLOCK_BEGIN, BLOCK_END, DEFAULTS, buildGtk3Css, buildGtk4Css, darken,
    normalizeOptions, prefersReducedMotion, removeBlock, upsertBlock,
} from '../src/lib/css.js';
import {DEFAULT_LAYOUT, isValidLayout, planApply, planRestore} from '../src/lib/layout.js';

const EMPTY = {valid: false, saved: '', applied: ''};

test('defaults match the plan', () => {
    const o = normalizeOptions({});
    assertEqual([o.closeColor, o.minimizeColor, o.maximizeColor], ['#FF5F57', '#FEBC2E', '#28C840']);
    assertEqual([o.diameter, o.spacing, o.symbols], [14, 8, 'hover']);
});

test('sizes are clamped to the planned ranges', () => {
    assertEqual(normalizeOptions({diameter: 40, spacing: 1}).diameter, 16);
    assertEqual(normalizeOptions({diameter: 40, spacing: 1}).spacing, 6);
    assertEqual(normalizeOptions({diameter: NaN}).diameter, DEFAULTS.diameter);
});

test('colours that are not #RRGGBB never reach the CSS', () => {
    const evil = '#FFF; } * { color: red; } x {';
    const css = buildGtk4Css({closeColor: evil}) + buildGtk3Css({closeColor: evil});
    assert(!css.includes('color: red'), 'injected text appeared in CSS');
    assert(css.includes(DEFAULTS.closeColor), 'fallback colour missing');
    assertEqual(normalizeOptions({minimizeColor: '#abcdef'}).minimizeColor, '#ABCDEF');
});

test('high contrast forces symbols on', () => {
    assertEqual(normalizeOptions({symbols: 'hover', highContrast: true}).symbols, 'always');
    assert(!buildGtk4Css({highContrast: true}).includes('opacity(0)'));
});

test('hover mode hides symbols until hover or focus', () => {
    const css = buildGtk4Css({});
    assert(css.includes('-gtk-icon-filter: opacity(0)'));
    assert(css.includes('windowcontrols:hover > button.close > image'));
    assert(css.includes('windowcontrols > button.close:focus-visible > image'));
    assert(!buildGtk4Css({symbols: 'always'}).includes('opacity(0)'));
});

test('only the three window buttons are targeted', () => {
    for (const css of [buildGtk4Css({}), buildGtk3Css({})]) {
        const selectors = css.split('{').map(s => s.split('}').pop()).join(',');
        for (const sel of selectors.split(',').map(s => s.trim()).filter(Boolean)) {
            if (sel.startsWith('/*') || /^windowcontrols(\.start:dir\((ltr|rtl)\))?$/.test(sel))
                continue;
            assert(/button(\.titlebutton)?\.(close|minimize|maximize)/.test(sel), `unexpected selector ${sel}`);
        }
    }
});

test('pressed colour is darker', () => {
    assertEqual(darken('#FF5F57'), '#D14E47');
    assertEqual(darken('#000000'), '#000000');
});

test('reduced motion removes transitions', () => {
    assert(buildGtk4Css({reducedMotion: true}).includes('transition: none'));
    assert(buildGtk4Css({}).includes('transition: background-color 120ms'));
    assert(!buildGtk3Css({}).includes('transition'), 'GTK 3 gradients do not animate');
});

test('reduced-motion enum is read correctly', () => {
    assert(prefersReducedMotion('reduce'));
    assert(!prefersReducedMotion('no-preference'));
    assert(prefersReducedMotion(true));
    assert(!prefersReducedMotion(false));
    assert(!prefersReducedMotion(undefined));
});

test('block is appended after user content and removed exactly', () => {
    for (const original of ['', 'label { color: blue; }\n', '/* mine */\n\n']) {
        const {text} = upsertBlock(original, 'a {}');
        assert(text.includes(BLOCK_BEGIN) && text.includes(BLOCK_END));
        assert(text.startsWith(original), 'user content moved');
        assertEqual(removeBlock(text).text, original, 'round trip');
    }
});

test('content without a final newline keeps its text', () => {
    const original = 'label { color: blue; }';
    const {text} = upsertBlock(original, 'a {}');
    assertEqual(removeBlock(text).text, `${original}\n`);
});

test('upsert replaces the existing block instead of adding another', () => {
    const once = upsertBlock('x {}\n', 'a {}').text;
    const twice = upsertBlock(once, 'b {}').text;
    assertEqual(twice.split(BLOCK_BEGIN).length, 2, 'one block');
    assert(twice.includes('b {}') && !twice.includes('a {}'));
    assertEqual(upsertBlock(twice, 'b {}').text, twice, 'idempotent');
});

test('user content after the block survives removal', () => {
    const withBlock = upsertBlock('x {}\n', 'a {}').text;
    const edited = `${withBlock}y {}\n`;
    assertEqual(removeBlock(edited).text, 'x {}\ny {}\n');
});

test('an unterminated block is left alone', () => {
    const broken = `x {}\n${BLOCK_BEGIN}\na {}\ny {}\n`;
    assertEqual(removeBlock(broken), {text: broken, found: false, malformed: true});
    assertEqual(upsertBlock(broken, 'b {}'), {text: broken, malformed: true});
});

test('layout validation', () => {
    assert(isValidLayout(DEFAULT_LAYOUT));
    assert(isValidLayout('appmenu:close'));
    assert(isValidLayout(':'));
    assert(!isValidLayout('close,minimize,maximize'));
    assert(!isValidLayout('close;rm -rf:'));
});

test('first enable saves the user layout', () => {
    const r = planApply({current: 'appmenu:close', desired: DEFAULT_LAYOUT, state: EMPTY});
    assertEqual(r, {write: DEFAULT_LAYOUT,
        state: {valid: true, saved: 'appmenu:close', applied: DEFAULT_LAYOUT}});
});

test('enable is a no-op when the user already has the layout', () => {
    const r = planApply({current: DEFAULT_LAYOUT, desired: DEFAULT_LAYOUT, state: EMPTY});
    assertEqual(r.write, null);
    assertEqual(planRestore({current: DEFAULT_LAYOUT, state: r.state}).write, null);
});

test('changing the layout in prefs keeps the original to restore', () => {
    const first = planApply({current: 'appmenu:close', desired: DEFAULT_LAYOUT, state: EMPTY});
    const second = planApply({current: DEFAULT_LAYOUT, desired: 'close,maximize:', state: first.state});
    assertEqual(second.state.saved, 'appmenu:close');
    assertEqual(planRestore({current: 'close,maximize:', state: second.state}).write, 'appmenu:close');
});

test('disable restores the saved layout', () => {
    const {state} = planApply({current: ':minimize,maximize,close', desired: DEFAULT_LAYOUT, state: EMPTY});
    assertEqual(planRestore({current: DEFAULT_LAYOUT, state}),
        {write: ':minimize,maximize,close', state: EMPTY});
});

test('disable keeps a layout the user changed meanwhile', () => {
    const {state} = planApply({current: 'appmenu:close', desired: DEFAULT_LAYOUT, state: EMPTY});
    assertEqual(planRestore({current: 'close:', state}), {write: null, state: EMPTY});
});

test('logout without disable still restores on the next disable', () => {
    const {state} = planApply({current: 'appmenu:close', desired: DEFAULT_LAYOUT, state: EMPTY});
    const nextLogin = planApply({current: DEFAULT_LAYOUT, desired: DEFAULT_LAYOUT, state});
    assertEqual(nextLogin.write, null);
    assertEqual(planRestore({current: DEFAULT_LAYOUT, state: nextLogin.state}).write, 'appmenu:close');
});

test('a user change made while the extension was off is the new original', () => {
    const {state} = planApply({current: 'appmenu:close', desired: DEFAULT_LAYOUT, state: EMPTY});
    // Shell crashed before disable; the user then picked another layout.
    const r = planApply({current: ':close', desired: DEFAULT_LAYOUT, state});
    assertEqual(r.state.saved, ':close');
});

await run('unit');
