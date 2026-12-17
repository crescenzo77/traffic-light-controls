// SPDX-License-Identifier: GPL-2.0-or-later
//
// Renders real GTK 4 header bars with the generated stylesheet and checks the
// pixels: order, colours, size, gap, inactive, hover and pressed states, and
// that title-bar height is unchanged. Run under a display, e.g. xvfb-run.
//
//   gjs -m tests/render-gtk4.js adw light   (libadwaita header bar)
//   gjs -m tests/render-gtk4.js adw dark
//   gjs -m tests/render-gtk4.js gtk light   (plain GTK 4, no libadwaita)
//
// Set TLC_OUT to a directory to keep PNG captures.

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {DEFAULTS, buildGtk4Css, darken} from '../src/lib/css.js';

const [mode = 'adw', scheme = 'light'] = ARGV;
const OUT = GLib.getenv('TLC_OUT');
const failures = [];
const check = (ok, msg) => {
    print(`${ok ? 'ok' : 'not ok'} - gtk4 ${mode} ${scheme}: ${msg}`);
    if (!ok)
        failures.push(msg);
};

if (mode === 'adw') {
    Adw.init();
    Adw.StyleManager.get_default().set_color_scheme(
        scheme === 'dark' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT);
} else {
    Gtk.init();
    Gtk.Settings.get_default().gtk_application_prefer_dark_theme = scheme === 'dark';
}
Gtk.Settings.get_default().gtk_decoration_layout = 'close,minimize,maximize:';

const loop = GLib.MainLoop.new(null, false);
const settle = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function* walk(widget) {
    yield widget;
    for (let c = widget.get_first_child(); c; c = c.get_next_sibling())
        yield* walk(c);
}

function capture(widget, name) {
    const w = widget.get_width();
    const h = widget.get_height();
    const snapshot = new Gtk.Snapshot();
    new Gtk.WidgetPaintable({widget}).snapshot(snapshot, w, h);
    const node = snapshot.to_node();
    const rect = new Graphene.Rect().init(0, 0, w, h);
    const texture = widget.get_native().get_renderer().render_texture(node, rect);
    if (OUT)
        texture.save_to_png(`${OUT}/gtk4-${mode}-${scheme}-${name}.png`);
    const downloader = Gdk.TextureDownloader.new(texture);
    downloader.set_format(Gdk.MemoryFormat.R8G8B8A8);
    const [bytes, stride] = downloader.download_bytes();
    const data = bytes.get_data();
    return {
        w, h,
        px(x, y) {
            const i = Math.round(y) * stride + Math.round(x) * 4;
            return [data[i], data[i + 1], data[i + 2], data[i + 3]];
        },
    };
}

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol = 8) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);
const fmt = p => `rgba(${p.join(',')})`;

function controls(headerbar) {
    const box = [...walk(headerbar)].find(w => w.css_name === 'windowcontrols' && w.get_mapped() &&
        [...walk(w)].some(c => c.has_css_class?.('close')));
    const buttons = {};
    for (const kind of ['close', 'minimize', 'maximize']) {
        const button = [...walk(box)].find(c => c.has_css_class?.(kind) && c.css_name === 'button');
        const image = button?.get_first_child();
        const [ok, b] = image.compute_bounds(headerbar);
        if (!ok)
            throw new Error(`no bounds for ${kind}`);
        const [, bb] = button.compute_bounds(headerbar);
        buttons[kind] = {button, image,
            cx: b.get_x() + b.get_width() / 2, cy: b.get_y() + b.get_height() / 2,
            x: b.get_x(), w: b.get_width(), bw: bb.get_width(), bh: bb.get_height()};
    }
    return {box, buttons};
}

// Pixels inside the circle (minus its anti-aliased rim) that satisfy `test`.
function share(img, b, test) {
    const r = b.w / 2 - 2;
    let hits = 0;
    let total = 0;
    for (let y = Math.ceil(b.cy - r); y <= b.cy + r; y++) {
        for (let x = Math.ceil(b.cx - r); x <= b.cx + r; x++) {
            if ((x - b.cx) ** 2 + (y - b.cy) ** 2 > r * r)
                continue;
            total++;
            if (test(img.px(x, y)))
                hits++;
        }
    }
    return hits / total;
}

// Finds a circle by colour in a capture: centre and horizontal extent. The
// tolerance includes the 1 px inset ring drawn at 12% black.
function locate(img, hex) {
    let n = 0, sx = 0, sy = 0, minX = Infinity, maxX = -Infinity;
    for (let y = 0; y < img.h; y++) {
        for (let x = 0; x < img.w; x++) {
            if (!near(img.px(x, y), rgb(hex), 48))
                continue;
            n++;
            sx += x;
            sy += y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
        }
    }
    if (!n)
        throw new Error(`no ${hex} circle found`);
    return {cx: sx / n, cy: sy / n, left: minX, right: maxX, width: maxX - minX + 1};
}

// Glyph pixels: clearly darker than the circle colour behind them.
const glyphShare = (img, b, hex) => share(img, b, p =>
    rgb(hex).reduce((sum, v, i) => sum + v - p[i], 0) > 150);

async function main() {
    const win = new Gtk.Window({default_width: 480, default_height: 160, title: 'Test'});
    const headerbar = mode === 'adw' ? new Adw.HeaderBar() : new Gtk.HeaderBar();
    win.set_titlebar(headerbar);
    win.set_child(new Gtk.Label({label: 'content'}));
    win.present();
    await settle(600);

    const heightBefore = headerbar.get_height();
    capture(headerbar, 'stock');

    const css = buildGtk4Css({});
    const errors = [];
    const provider = new Gtk.CssProvider();
    provider.connect('parsing-error', (_p, section, error) =>
        errors.push(`${section.to_string()}: ${error.message}`));
    provider.load_from_string(css);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_USER);
    check(errors.length === 0, `CSS parses without errors ${errors.join('; ')}`);

    // Make the window look focused regardless of the window manager.
    win.unset_state_flags(Gtk.StateFlags.BACKDROP);
    await settle(400);

    const {box, buttons: b} = controls(headerbar);
    const active = capture(headerbar, 'active');
    check(box.has_css_class('start'), 'controls sit at the start (left) of the header bar');
    check(b.close.cx < b.minimize.cx && b.minimize.cx < b.maximize.cx, 'order is close, minimize, maximize');
    check(b.maximize.cx < active.w / 2, 'all three are in the left half');
    check(Math.abs(headerbar.get_height() - heightBefore) <= 1,
        `header bar height unchanged (${heightBefore} -> ${headerbar.get_height()})`);

    const colors = {close: DEFAULTS.closeColor, minimize: DEFAULTS.minimizeColor, maximize: DEFAULTS.maximizeColor};
    // Sample where the circles are actually drawn; widget bounds and the
    // snapshot origin differ for some header bars.
    for (const [kind, hex] of Object.entries(colors))
        Object.assign(b[kind], locate(active, hex));
    for (const [kind, hex] of Object.entries(colors)) {
        const p = active.px(b[kind].cx, b[kind].cy);
        check(near(p, rgb(hex)), `${kind} circle is ${hex} (got ${fmt(p)})`);
        check(b[kind].bw > b[kind].w && b[kind].bh > b[kind].w,
            `${kind} click area ${b[kind].bw}x${b[kind].bh} is larger than the ${b[kind].w}px circle`);
    }
    const s1 = b.close;
    const s2 = b.minimize;
    check(Math.abs(s1.width - DEFAULTS.diameter) <= 1, `circle diameter ${s1.width}px (target ${DEFAULTS.diameter})`);
    const gap = s2.left - s1.right - 1;
    check(Math.abs(gap - DEFAULTS.spacing) <= 1, `gap ${gap}px (target ${DEFAULTS.spacing})`);
    check(s1.left >= 12 && s1.left <= 16, `first circle starts ${s1.left}px from the left edge (target 12-16)`);
    for (const [kind, hex] of Object.entries(colors))
        check(glyphShare(active, b[kind], hex) === 0, `${kind} symbol hidden without hover`);

    // Hovering the group reveals all three symbols.
    box.set_state_flags(Gtk.StateFlags.PRELIGHT, false);
    await settle(400);
    const hover = capture(headerbar, 'hover');
    for (const [kind, hex] of Object.entries(colors)) {
        const g = glyphShare(hover, b[kind], hex);
        check(g > 0.015, `${kind} symbol visible on hover (${(g * 100).toFixed(0)}% of circle)`);
    }
    box.unset_state_flags(Gtk.StateFlags.PRELIGHT);

    // Pressed.
    b.close.button.set_state_flags(Gtk.StateFlags.ACTIVE, false);
    await settle(400);
    const pressed = capture(headerbar, 'pressed');
    const pp = pressed.px(b.close.cx, b.close.cy);
    check(near(pp, rgb(darken(colors.close))), `pressed close is darker ${darken(colors.close)} (got ${fmt(pp)})`);
    b.close.button.unset_state_flags(Gtk.StateFlags.ACTIVE);

    // Inactive window: neutral circles that still stand out from the bar.
    win.set_state_flags(Gtk.StateFlags.BACKDROP, false);
    await settle(400);
    const backdrop = capture(headerbar, 'backdrop');
    for (const kind of Object.keys(colors)) {
        const p = backdrop.px(b[kind].cx, b[kind].cy);
        const bg = backdrop.px(b[kind].cx, 2);
        const neutral = Math.max(...p.slice(0, 3)) - Math.min(...p.slice(0, 3)) <= 12;
        const diff = Math.abs(p[0] - bg[0]);
        check(neutral && diff >= 20, `${kind} inactive is grey and visible (${fmt(p)} on ${fmt(bg)})`);
    }

    // Hovering an inactive window's controls restores the colours.
    box.set_state_flags(Gtk.StateFlags.PRELIGHT, false);
    await settle(400);
    const backdropHover = capture(headerbar, 'backdrop-hover');
    for (const [kind, hex] of Object.entries(colors)) {
        // The theme may fade the whole header bar of an inactive window, so check
        // for the button's hue rather than its exact colour.
        const want = rgb(hex);
        const top = want.indexOf(Math.max(...want));
        const c = share(backdropHover, b[kind], p =>
            p.indexOf(Math.max(...p.slice(0, 3))) === top && Math.max(...p.slice(0, 3)) - Math.min(...p.slice(0, 3)) > 40);
        check(c > 0.5, `${kind} colour returns on inactive hover (${(c * 100).toFixed(0)}% of circle)`);
    }

    win.destroy();
}

main().catch(e => {
    failures.push(e.message);
    print(`not ok - gtk4 ${mode} ${scheme}: ${e.message}\n${e.stack}`);
}).finally(() => loop.quit());
loop.run();
System.exit(failures.length ? 1 : 0);
