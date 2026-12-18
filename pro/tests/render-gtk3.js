// SPDX-License-Identifier: GPL-2.0-or-later
//
// Renders a GTK 3 header bar with the generated stylesheet under a real theme
// and checks the pixels. Run under a display, e.g. xvfb-run.
//
//   gjs -m tests/render-gtk3.js Yaru
//   gjs -m tests/render-gtk3.js Yaru-dark
//   gjs -m tests/render-gtk3.js Adwaita
//
// Set TLC_OUT to a directory to keep PNG captures.

import Gdk from 'gi://Gdk?version=3.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=3.0';
import System from 'system';

import {DEFAULTS, buildGtk3Css, darken} from '../src/lib/css.js';

const [theme = 'Yaru'] = ARGV;
const OUT = GLib.getenv('TLC_OUT');
const failures = [];
const check = (ok, msg) => {
    print(`${ok ? 'ok' : 'not ok'} - gtk3 ${theme}: ${msg}`);
    if (!ok)
        failures.push(msg);
};

Gtk.init(null);
const gtkSettings = Gtk.Settings.get_default();
gtkSettings.gtk_theme_name = theme;
gtkSettings.gtk_decoration_layout = 'close,minimize,maximize:';

const colors = {close: DEFAULTS.closeColor, minimize: DEFAULTS.minimizeColor, maximize: DEFAULTS.maximizeColor};
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

function pump(ms) {
    const until = GLib.get_monotonic_time() + ms * 1000;
    while (GLib.get_monotonic_time() < until)
        GLib.MainContext.default().iteration(false);
}

function capture(win, name) {
    const pixbuf = win.get_pixbuf();
    if (OUT)
        pixbuf.savev(`${OUT}/gtk3-${theme}-${name}.png`, 'png', [], []);
    const data = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride();
    const n = pixbuf.get_n_channels();
    return {
        w: pixbuf.get_width(), h: pixbuf.get_height(),
        px(x, y) {
            const i = Math.round(y) * stride + Math.round(x) * n;
            return [data[i], data[i + 1], data[i + 2]];
        },
    };
}

function locate(img, hex, tol = 48) {
    let count = 0, sx = 0, sy = 0, minX = Infinity, maxX = -Infinity;
    for (let y = 0; y < img.h; y++) {
        for (let x = 0; x < img.w; x++) {
            if (!near(img.px(x, y), rgb(hex), tol))
                continue;
            count++;
            sx += x;
            sy += y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
        }
    }
    if (!count)
        throw new Error(`no ${hex} circle found`);
    return {cx: sx / count, cy: sy / count, left: minX, right: maxX, width: maxX - minX + 1};
}

function share(img, c, radius, test) {
    let hits = 0, total = 0;
    for (let y = Math.ceil(c.cy - radius); y <= c.cy + radius; y++) {
        for (let x = Math.ceil(c.cx - radius); x <= c.cx + radius; x++) {
            if ((x - c.cx) ** 2 + (y - c.cy) ** 2 > radius * radius)
                continue;
            total++;
            if (test(img.px(x, y)))
                hits++;
        }
    }
    return hits / total;
}

function titleButtons(widget, found = {}) {
    const ctx = widget.get_style_context();
    for (const kind of Object.keys(colors)) {
        if (ctx.has_class('titlebutton') && ctx.has_class(kind))
            found[kind] = widget;
    }
    if (widget instanceof Gtk.Container) {
        const children = [];
        widget.forall(child => children.push(child));
        for (const child of children)
            titleButtons(child, found);
    }
    return found;
}

function main() {
    const win = new Gtk.OffscreenWindow();
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    const headerbar = new Gtk.HeaderBar({show_close_button: true, title: 'Test'});
    headerbar.get_style_context().add_class('titlebar');
    box.add(headerbar);
    box.add(new Gtk.Label({label: 'content', height_request: 80}));
    win.add(box);
    win.set_default_size(480, 140);
    win.show_all();
    pump(500);
    const heightBefore = headerbar.get_allocated_height();
    capture(win, 'stock');

    const css = buildGtk3Css({});
    const errors = [];
    const provider = new Gtk.CssProvider();
    provider.connect('parsing-error', (_p, section, error) => errors.push(error.message));
    try {
        provider.load_from_data(new TextEncoder().encode(css));
    } catch (e) {
        errors.push(e.message);
    }
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_USER);
    check(errors.length === 0, `CSS parses without errors ${errors.join('; ')}`);

    win.unset_state_flags(Gtk.StateFlags.BACKDROP);
    pump(400);
    const buttons = titleButtons(headerbar);
    check(Object.keys(buttons).length === 3, `found close, minimize and maximize (${Object.keys(buttons)})`);
    const active = capture(win, 'active');
    const c = {};
    for (const [kind, hex] of Object.entries(colors))
        c[kind] = locate(active, hex);

    check(c.close.cx < c.minimize.cx && c.minimize.cx < c.maximize.cx, 'order is close, minimize, maximize');
    check(c.maximize.cx < active.w / 2, 'all three are in the left half');
    check(Math.abs(headerbar.get_allocated_height() - heightBefore) <= 2,
        `header bar height ${heightBefore} -> ${headerbar.get_allocated_height()}`);
    check(Math.abs(c.close.width - DEFAULTS.diameter) <= 1, `circle diameter ${c.close.width}px (target ${DEFAULTS.diameter})`);
    const gap = c.minimize.left - c.close.right - 1;
    check(Math.abs(gap - DEFAULTS.spacing) <= 1, `gap ${gap}px (target ${DEFAULTS.spacing})`);
    check(c.close.left >= 12 && c.close.left <= 16, `first circle starts ${c.close.left}px from the left edge (target 12-16)`);
    const r = DEFAULTS.diameter / 2 - 2;
    const glyph = (img, kind) => share(img, c[kind], r, p =>
        rgb(colors[kind]).reduce((sum, v, i) => sum + v - p[i], 0) > 150);
    for (const kind of Object.keys(colors)) {
        const [, , w, h] = [0, 0, buttons[kind].get_allocated_width(), buttons[kind].get_allocated_height()];
        check(w > DEFAULTS.diameter && h > DEFAULTS.diameter, `${kind} click area ${w}x${h} is larger than the circle`);
        check(glyph(active, kind) === 0, `${kind} symbol hidden without hover`);
    }

    buttons.close.set_state_flags(Gtk.StateFlags.FOCUSED, false);
    pump(400);
    check(glyph(capture(win, 'focus'), 'close') > 0.015, 'symbol visible on keyboard focus');
    buttons.close.unset_state_flags(Gtk.StateFlags.FOCUSED);
    for (const kind of Object.keys(colors))
        buttons[kind].set_state_flags(Gtk.StateFlags.PRELIGHT, false);
    pump(400);
    const hover = capture(win, 'hover');
    for (const kind of Object.keys(colors)) {
        const g = glyph(hover, kind);
        check(g > 0.015, `${kind} symbol visible on hover (${(g * 100).toFixed(0)}% of circle)`);
        buttons[kind].unset_state_flags(Gtk.StateFlags.PRELIGHT);
    }

    buttons.close.set_state_flags(Gtk.StateFlags.ACTIVE, false);
    pump(400);
    const pressed = capture(win, 'pressed');
    const pp = pressed.px(c.close.cx, c.close.cy);
    check(near(pp, rgb(darken(colors.close)), 10), `pressed close is ${darken(colors.close)} (got ${pp})`);
    buttons.close.unset_state_flags(Gtk.StateFlags.ACTIVE);

    win.set_state_flags(Gtk.StateFlags.BACKDROP, false);
    pump(400);
    const backdrop = capture(win, 'backdrop');
    for (const kind of Object.keys(colors)) {
        const p = backdrop.px(c[kind].cx, c[kind].cy);
        const bg = backdrop.px(c[kind].cx, 2);
        const neutral = Math.max(...p) - Math.min(...p) <= 12;
        check(neutral && Math.abs(p[0] - bg[0]) >= 15, `${kind} inactive is grey and visible (${p} on ${bg})`);
    }
    buttons.close.set_state_flags(Gtk.StateFlags.PRELIGHT, false);
    pump(400);
    const backdropHover = capture(win, 'backdrop-hover');
    const ph = share(backdropHover, c.close, r, p => near(p, rgb(colors.close), 40));
    check(ph > 0.5, `close colour returns on inactive hover (${(ph * 100).toFixed(0)}% of circle)`);
    win.destroy();
}

try {
    main();
} catch (e) {
    failures.push(e.message);
    print(`not ok - gtk3 ${theme}: ${e.message}\n${e.stack}`);
}
System.exit(failures.length ? 1 : 0);
