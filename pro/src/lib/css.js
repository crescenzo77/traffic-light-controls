// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pure helpers that build the window-control stylesheets and edit managed
// blocks inside CSS / JS configuration files. Nothing here imports Gio, GTK
// or GNOME Shell, so the extension, preferences and tests can all share it.

export const BLOCK_BEGIN =
    '/* >>> traffic-light-controls-pro: managed by a GNOME Shell extension; edits inside this block are replaced >>> */';
export const BLOCK_END = '/* <<< traffic-light-controls-pro <<< */';

export const KINDS = Object.freeze(['close', 'minimize', 'maximize']);

export const LIMITS = Object.freeze({
    diameter: [12, 16],
    spacing: [6, 10],
});

export const DEFAULTS = Object.freeze({
    diameter: 14,
    spacing: 8,
    closeColor: '#FF5F57',
    minimizeColor: '#FEBC2E',
    maximizeColor: '#28C840',
    symbols: 'hover',
    maximizeGlyph: 'arrows',
    highContrast: false,
    reducedMotion: false,
});

// Glyph colour drawn on top of a coloured circle, and the thin ring around it.
const GLYPH = 'rgba(0, 0, 0, 0.62)';
const RING = 'rgba(0, 0, 0, 0.12)';
const RING_HIGH_CONTRAST = 'rgba(0, 0, 0, 0.55)';
// Icon size GTK 3 renders title-button glyphs at before our transform.
const GTK3_ICON_PX = 16;
// Default GtkHeaderBar spacing between its title buttons.
const GTK3_HEADERBAR_SPACING = 6;
// Extra space before the first GTK 3 title button, see START_INSET.
const GTK3_START_INSET = 6;
// Extra space before the first control so it sits 12-16 px from the edge.
const START_INSET = 3;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value) {
    return typeof value === 'string' && HEX_COLOR.test(value);
}

export function clampInt(value, [min, max], fallback) {
    if (!Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Validates user-controlled values before they reach CSS or Cairo drawing.
 * Colours must be plain #RRGGBB so nothing else can be injected.
 *
 * @param {object} raw partial options
 * @returns {object} complete, safe options
 */
export function normalizeOptions(raw = {}) {
    const color = (value, fallback) =>
        isHexColor(value) ? value.toUpperCase() : fallback;
    const highContrast = raw.highContrast === true;
    return {
        diameter: clampInt(raw.diameter, LIMITS.diameter, DEFAULTS.diameter),
        spacing: clampInt(raw.spacing, LIMITS.spacing, DEFAULTS.spacing),
        closeColor: color(raw.closeColor, DEFAULTS.closeColor),
        minimizeColor: color(raw.minimizeColor, DEFAULTS.minimizeColor),
        maximizeColor: color(raw.maximizeColor, DEFAULTS.maximizeColor),
        // High contrast always shows the symbols, so state is never colour-only.
        symbols: raw.symbols === 'always' || highContrast ? 'always' : 'hover',
        maximizeGlyph: raw.maximizeGlyph === 'plus' ? 'plus' : 'arrows',
        highContrast,
        reducedMotion: raw.reducedMotion === true,
    };
}

/**
 * Darkens a #RRGGBB colour for the pressed state.
 *
 * @param {string} hex colour
 * @param {number} factor 0..1, lower is darker
 * @returns {string} #RRGGBB
 */
export function darken(hex, factor = 0.82) {
    const n = parseInt(hex.slice(1), 16);
    const channel = shift => Math.round(((n >> shift) & 0xff) * factor);
    const out = (channel(16) << 16) | (channel(8) << 8) | channel(0);
    return `#${out.toString(16).padStart(6, '0').toUpperCase()}`;
}

/**
 * Parses a validated #RRGGBB string into [r, g, b] in 0..1 for Cairo.
 *
 * @param {string} hex colour
 * @returns {[number, number, number]} normalized RGB tuple
 */
export function hexToRgbUnit(hex) {
    const safe = isHexColor(hex) ? hex : '#808080';
    const n = parseInt(safe.slice(1), 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
}

function colorsByKind(o) {
    return {close: o.closeColor, minimize: o.minimizeColor, maximize: o.maximizeColor};
}

function geometry(o) {
    const glyph = o.diameter - 4;
    return {
        glyph,
        glyphPad: (o.diameter - glyph) / 2,
        // Horizontal hit area: the circle plus the gap to its neighbour.
        hitWidth: o.diameter + o.spacing,
    };
}

function rule(selectors, declarations) {
    const body = declarations.filter(Boolean).map(d => `    ${d};`).join('\n');
    return `${selectors.join(',\n')} {\n${body}\n}`;
}

/**
 * Stylesheet for GTK 4 and libadwaita windows (GtkWindowControls).
 * Also styles XWayland server-side decorations drawn by mutter-x11-frames.
 *
 * @param {object} raw options, see normalizeOptions
 * @returns {string} CSS
 */
export function buildGtk4Css(raw) {
    const o = normalizeOptions(raw);
    const g = geometry(o);
    const colors = colorsByKind(o);
    const ring = o.highContrast ? RING_HIGH_CONTRAST : RING;
    const hide = o.symbols === 'hover';
    const btn = (kind, state = '', wc = 'windowcontrols') => `${wc} > button.${kind}${state}`;
    const img = (kind, state = '', wc) => `${btn(kind, state, wc)} > image`;
    const each = fn => KINDS.map(fn);
    // Keep libadwaita button heights (34 px in header bars, 30 px in compact
    // default-decoration bars) so title bars do not change height.
    const vpad = height => `padding: ${Math.max(0, (height - o.diameter) / 2)}px 0`;

    const out = [
        '/* Window controls (GTK 4 / libadwaita) */',
        rule(each(k => btn(k)), [
            `min-width: ${g.hitWidth}px`,
            'min-height: 0',
            vpad(34),
            'margin: 0',
            'background: none',
            'box-shadow: none',
        ]),
        rule(each(k => btn(k, '', 'headerbar.default-decoration windowcontrols')), [vpad(30)]),
        rule(['windowcontrols'], ['border-spacing: 0']),
        // Bring the first circle 12-16 px in from the window edge.
        rule(['windowcontrols.start:dir(ltr)'], [`margin-left: ${START_INSET}px`]),
        rule(['windowcontrols.start:dir(rtl)'], [`margin-right: ${START_INSET}px`]),
        // GTK min sizes exclude padding: glyph plus padding gives the diameter.
        rule(each(k => img(k)), [
            `min-width: ${g.glyph}px`,
            `min-height: ${g.glyph}px`,
            `padding: ${g.glyphPad}px`,
            `-gtk-icon-size: ${g.glyph}px`,
            'border-radius: 9999px',
            'background-image: none',
            `box-shadow: inset 0 0 0 1px ${ring}`,
            `color: ${GLYPH}`,
            hide ? '-gtk-icon-filter: opacity(0)' : null,
            o.reducedMotion ? 'transition: none' : 'transition: background-color 120ms ease-out',
        ]),
        ...KINDS.map(k => rule([img(k)], [`background-color: ${colors[k]}`])),
    ];

    if (hide) {
        out.push(rule(
            [...each(k => img(k, '', 'windowcontrols:hover')), ...each(k => img(k, ':focus-visible'))],
            ['-gtk-icon-filter: none']));
    }

    out.push(rule(each(k => img(k, ':backdrop')), [
        'color: inherit',
        'background-color: color-mix(in srgb, currentColor 25%, transparent)',
        o.highContrast ? `box-shadow: inset 0 0 0 1px ${ring}` : 'box-shadow: none',
    ]));
    for (const k of KINDS) {
        out.push(rule([img(k, ':backdrop', 'windowcontrols:hover')], [
            `color: ${GLYPH}`,
            `background-color: ${colors[k]}`,
            `box-shadow: inset 0 0 0 1px ${ring}`,
        ]));
    }
    for (const k of KINDS) {
        out.push(rule([img(k, ':active'), img(k, ':active', 'windowcontrols:hover')],
            [`background-color: ${darken(colors[k])}`]));
    }
    return `${out.join('\n\n')}\n`;
}

/**
 * Stylesheet for GTK 3 windows (title buttons in header bars and titlebars).
 *
 * @param {object} raw options, see normalizeOptions
 * @returns {string} CSS
 */
export function buildGtk3Css(raw) {
    const o = normalizeOptions(raw);
    const colors = colorsByKind(o);
    const hide = o.symbols === 'hover';
    const btns = (kind, state = '') => [
        `headerbar button.titlebutton.${kind}${state}`,
        `.titlebar button.titlebutton.${kind}${state}`,
    ];
    const imgs = (kind, state = '') => btns(kind, state).map(s => `${s} image`);
    const each = fn => KINDS.flatMap(fn);
    const hiddenGlyph = 'color: transparent';
    const r = o.diameter / 2;
    const px = v => `${Number(v.toFixed(2))}px`;
    const at = v => `${Number((Math.min(v, r) / r * 100).toFixed(2))}%`;
    const clear = color => `alpha(${color}, 0)`;
    const disc = (fill, ring) => ring
        ? `background-image: radial-gradient(circle closest-side, ${fill} 0, ${fill} ${at(r - 1.6)}, ` +
          `${ring} ${at(r - 1.1)}, ${ring} ${at(r - 1)}, ${clear(ring)} 100%)`
        : `background-image: radial-gradient(circle closest-side, ${fill} 0, ${fill} ${at(r - 1)}, ` +
          `${clear(fill)} 100%)`;
    const ringOf = hex => darken(hex, o.highContrast ? 0.45 : 0.88);
    const hpad = Math.max(0, (o.spacing - GTK3_HEADERBAR_SPACING - (GTK3_ICON_PX - o.diameter)) / 2);
    const scale = Math.min(1, (o.diameter - 2) / GTK3_ICON_PX).toFixed(3);
    const inactive = 'alpha(@theme_unfocused_fg_color, 0.25)';

    const out = [
        '/* Window controls (GTK 3) */',
        rule([...each(k => btns(k)), ...each(k => btns(k, ':hover')), ...each(k => btns(k, ':active')),
            ...each(k => btns(k, ':backdrop'))], [
            'min-width: 0',
            'min-height: 0',
            `padding: 6px ${px(hpad)}`,
            'margin: 0',
            'border: none',
            'background: none',
            'background-image: none',
            'box-shadow: none',
            'text-shadow: none',
            '-gtk-icon-shadow: none',
        ]),
        rule(each(k => btns(k, ':first-child:dir(ltr)')), [`margin-left: ${GTK3_START_INSET}px`]),
        rule(each(k => btns(k, ':first-child:dir(rtl)')), [`margin-right: ${GTK3_START_INSET}px`]),
        rule(each(k => imgs(k)), [
            `min-width: ${GTK3_ICON_PX}px`,
            `min-height: ${GTK3_ICON_PX}px`,
            'padding: 0',
            'margin: 0',
            'border: none',
            'background-color: transparent',
            `background-size: ${o.diameter}px ${o.diameter}px`,
            'background-position: center',
            'background-repeat: no-repeat',
            'box-shadow: none',
            `-gtk-icon-transform: scale(${scale})`,
            '-gtk-icon-shadow: none',
            hide ? hiddenGlyph : `color: ${GLYPH}`,
        ]),
        ...KINDS.map(k => rule(imgs(k), [disc(colors[k], ringOf(colors[k]))])),
    ];

    if (hide)
        out.push(rule([...each(k => imgs(k, ':hover')), ...each(k => imgs(k, ':focus'))], [`color: ${GLYPH}`]));

    out.push(rule(each(k => imgs(k, ':backdrop')), [
        o.highContrast ? disc(inactive, 'alpha(@theme_unfocused_fg_color, 0.6)') : disc(inactive),
        hide ? hiddenGlyph : 'color: @theme_unfocused_fg_color',
    ]));
    for (const k of KINDS) {
        out.push(rule(imgs(k, ':backdrop:hover'), [
            disc(colors[k], ringOf(colors[k])),
            `color: ${GLYPH}`,
        ]));
    }
    for (const k of KINDS) {
        const pressed = darken(colors[k]);
        out.push(rule(imgs(k, ':active'), [disc(pressed, ringOf(pressed))]));
    }

    return `${out.join('\n\n')}\n`;
}

// Older releases inserted a blank line after a trailing newline. Mark the
// distinct case where the separator also supplied a missing final newline.
const JOINED = '/* TLC: preceding line had no newline */';

export function removeBlock(text, {begin = BLOCK_BEGIN, end = BLOCK_END} = {}) {
    const invalid = {text, found: false, malformed: true};
    // Reject damaged marker lines with the same extension name. Standard
    // and Pro must never mistake each other's blocks for their own.
    const beginPrefix = begin.split(':')[0] + ':';
    const endPrefix = end.slice(0, end.lastIndexOf(' <<<') + 1);
    const chunks = [];
    let cursor = 0;
    let start = -1;
    let joined = false;
    let found = false;
    let offset = 0;
    for (const line of text.split('\n')) {
        const value = line.endsWith('\r') ? line.slice(0, -1) : line;
        if (value === begin) {
            if (start >= 0)
                return invalid;
            start = offset;
            joined = false;
        } else if (value === end) {
            if (start < 0)
                return invalid;
            let prefix = text.slice(cursor, start);
            if (joined) {
                if (!prefix.endsWith('\n'))
                    return invalid;
                prefix = prefix.slice(0, -1);
            } else if (prefix.endsWith('\n\n')) {
                prefix = prefix.slice(0, -1);
            }
            chunks.push(prefix);
            cursor = offset + line.length + 1;
            start = -1;
            found = true;
        } else if (value.includes(begin) || value.includes(end) ||
            value.includes(beginPrefix) || (endPrefix && value.includes(endPrefix)) ||
            (start >= 0 && /(?:>>>|<<<) traffic-light-controls\b/.test(value))) {
            return invalid;
        } else if (start >= 0 && value === JOINED) {
            if (offset !== start + begin.length + 1)
                return invalid;
            joined = true;
        }
        offset += line.length + 1;
    }
    if (start >= 0)
        return invalid;
    chunks.push(text.slice(cursor));
    return {text: chunks.join(''), found, malformed: false};
}

export function upsertBlock(text, body, {begin = BLOCK_BEGIN, end = BLOCK_END} = {}) {
    const {text: base, malformed, found} = removeBlock(text, {begin, end});
    if (malformed)
        return {text, malformed};
    const join = base && !base.endsWith('\n') ? `${JOINED}\n` : '';
    const block = `${begin}\n${join}${body.trimEnd()}\n${end}\n`;
    return {text: base + (base ? '\n' : '') + block, malformed: false, found};
}
