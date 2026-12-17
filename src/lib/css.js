// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pure helpers that build the window-control stylesheets and edit the managed
// block inside a user's gtk.css. Nothing here imports Gio, GTK or GNOME Shell,
// so the extension, its preferences window and the tests can all share it.

export const BLOCK_BEGIN =
    '/* >>> traffic-light-controls: managed by a GNOME Shell extension; edits inside this block are replaced >>> */';
export const BLOCK_END = '/* <<< traffic-light-controls <<< */';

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

function clampInt(value, [min, max], fallback) {
    if (!Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Validates user-controlled values before they reach CSS. Colours must be
 * plain #RRGGBB so nothing else can be injected into the stylesheet.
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
        highContrast,
        reducedMotion: raw.reducedMotion === true,
    };
}

/**
 * Reads org.gnome.desktop.a11y.interface reduced-motion. The key is an enum
 * ('no-preference' or 'reduce'); a plain boolean is accepted too.
 *
 * @param {*} value the key's unpacked value
 * @returns {boolean} true when the user asked for less motion
 */
export function prefersReducedMotion(value) {
    return value === true || value === 'reduce';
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
    // Keep the libadwaita button heights (34 px in header bars, 30 px in the
    // compact default-decoration bars) so title bars do not change height.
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
        // Reveal every symbol while the pointer is over the group, and on the
        // button that has keyboard focus.
        out.push(rule(
            [...each(k => img(k, '', 'windowcontrols:hover')), ...each(k => img(k, ':focus-visible'))],
            ['-gtk-icon-filter: none']));
    }

    // Inactive windows: neutral circles derived from the header-bar text colour,
    // so they suit light and dark styles alike.
    out.push(rule(each(k => img(k, ':backdrop')), [
        'color: inherit',
        'background-color: color-mix(in srgb, currentColor 25%, transparent)',
        o.highContrast ? `box-shadow: inset 0 0 0 1px ${ring}` : 'box-shadow: none',
    ]));
    // Hovering an inactive window's controls shows their colours again.
    for (const k of KINDS) {
        out.push(rule([img(k, ':backdrop', 'windowcontrols:hover')], [
            `color: ${GLYPH}`,
            `background-color: ${colors[k]}`,
            `box-shadow: inset 0 0 0 1px ${ring}`,
        ]));
    }
    // Pressed state last so it wins over hover and backdrop rules.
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
    // GTK 3 will not draw an icon image smaller than the 16 px icon, so the
    // circle is a radial gradient painted as one centred, diameter-sized
    // background tile. The tile bounds the circle exactly for any planned
    // diameter from 12 to 16 px.
    const r = o.diameter / 2;
    const px = v => `${Number(v.toFixed(2))}px`;
    // Fading to a transparent copy of the same colour avoids the dark fringe
    // that fading to "transparent" (transparent black) leaves in GTK 3.
    const at = v => `${Number((Math.min(v, r) / r * 100).toFixed(2))}%`;
    const clear = color => `alpha(${color}, 0)`;
    // The last pixel fades out over 1 px, which anti-aliases the edge.
    const disc = (fill, ring) => ring
        ? `background-image: radial-gradient(circle closest-side, ${fill} 0, ${fill} ${at(r - 1.6)}, ` +
          `${ring} ${at(r - 1.1)}, ${ring} ${at(r - 1)}, ${clear(ring)} 100%)`
        : `background-image: radial-gradient(circle closest-side, ${fill} 0, ${fill} ${at(r - 1)}, ` +
          `${clear(fill)} 100%)`;
    const ringOf = hex => darken(hex, o.highContrast ? 0.45 : 0.88);
    // The header bar spaces title buttons 6 px apart, and each circle sits in a
    // 16 px image, so horizontal padding makes up the rest of the gap.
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
        // Bring the first circle 12-16 px in from the window edge.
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
        out.push(rule(each(k => imgs(k, ':hover')), [`color: ${GLYPH}`]));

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


/**
 * Removes every managed block from a gtk.css text.
 *
 * @param {string} text file contents
 * @returns {{text: string, found: boolean, malformed: boolean}} result. A
 *   begin marker without an end marker is reported as malformed and the text
 *   is returned unchanged, so user content is never cut off.
 */
export function removeBlock(text) {
    let rest = text;
    let found = false;
    for (;;) {
        const begin = rest.indexOf(BLOCK_BEGIN);
        if (begin < 0)
            break;
        const end = rest.indexOf(BLOCK_END, begin);
        if (end < 0)
            return {text, found, malformed: true};
        let before = rest.slice(0, begin);
        let after = rest.slice(end + BLOCK_END.length);
        if (after.startsWith('\n'))
            after = after.slice(1);
        // Drop the blank separator line upsertBlock adds before the block.
        if (before.endsWith('\n\n'))
            before = before.slice(0, -1);
        rest = before + after;
        found = true;
    }
    return {text: rest, found, malformed: false};
}

/**
 * Appends or replaces the managed block, keeping all other content.
 *
 * @param {string} text file contents ('' when the file does not exist)
 * @param {string} css stylesheet for the block
 * @returns {{text: string, malformed: boolean}} new contents
 */
export function upsertBlock(text, css) {
    const stripped = removeBlock(text);
    if (stripped.malformed)
        return {text, malformed: true};
    const base = stripped.text;
    const block = `${BLOCK_BEGIN}\n${css.trimEnd()}\n${BLOCK_END}\n`;
    let sep = '';
    if (base !== '')
        sep = base.endsWith('\n') ? '\n' : '\n\n';
    return {text: base + sep + block, malformed: false};
}
