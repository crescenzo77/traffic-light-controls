// SPDX-License-Identifier: GPL-2.0-or-later
//
// Crisp Cairo-rendered HiDPI macOS traffic-light button cluster + right-click
// window action / quick-tune PopupMenu for a single overlaid Meta.Window.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {darken, hexToRgbUnit, normalizeOptions} from './css.js';
import {isDarkColor, rgbToCss} from './colorSampler.js';
import {buttonOrderForCorner} from './layout.js';

const TWO_PI = Math.PI * 2;

function drawGlyph(cr, kind, cx, cy, radius, {maximized, maximizeGlyph}) {
    const r = radius;
    cr.save();
    cr.setSourceRGBA(0, 0, 0, 0.65);
    cr.setLineCap(1); // CAIRO_LINE_CAP_ROUND
    cr.setLineJoin(1); // CAIRO_LINE_JOIN_ROUND

    if (kind === 'close') {
        const d = r * 0.44;
        cr.setLineWidth(Math.max(1.15, r * 0.21));
        cr.moveTo(cx - d, cy - d);
        cr.lineTo(cx + d, cy + d);
        cr.moveTo(cx + d, cy - d);
        cr.lineTo(cx - d, cy + d);
        cr.stroke();
    } else if (kind === 'minimize') {
        const d = r * 0.52;
        cr.setLineWidth(Math.max(1.2, r * 0.21));
        cr.moveTo(cx - d, cy);
        cr.lineTo(cx + d, cy);
        cr.stroke();
    } else if (kind === 'maximize') {
        if (maximizeGlyph === 'plus') {
            const d = r * 0.50;
            cr.setLineWidth(Math.max(1.2, r * 0.21));
            cr.moveTo(cx - d, cy);
            cr.lineTo(cx + d, cy);
            cr.moveTo(cx, cy - d);
            cr.lineTo(cx, cy + d);
            cr.stroke();
        } else if (maximized) {
            // Inward-pointing diagonal triangles (restore from maximize).
            const o = r * 0.10;
            const s = r * 0.44;
            // Top-right triangle pointing down-left toward center
            cr.moveTo(cx + o, cy - o);
            cr.lineTo(cx + o + s, cy - o);
            cr.lineTo(cx + o, cy - o - s);
            cr.closePath();
            cr.fill();
            // Bottom-left triangle pointing up-right toward center
            cr.moveTo(cx - o, cy + o);
            cr.lineTo(cx - o - s, cy + o);
            cr.lineTo(cx - o, cy + o + s);
            cr.closePath();
            cr.fill();
        } else {
            // Outward-pointing diagonal triangles (classic modern macOS green glyph).
            const e = r * 0.48;
            const s = r * 0.46;
            // Top-right corner triangle
            cr.moveTo(cx + e, cy - e);
            cr.lineTo(cx + e - s, cy - e);
            cr.lineTo(cx + e, cy - e + s);
            cr.closePath();
            cr.fill();
            // Bottom-left corner triangle
            cr.moveTo(cx - e, cy + e);
            cr.lineTo(cx - e + s, cy + e);
            cr.lineTo(cx - e, cy + e - s);
            cr.closePath();
            cr.fill();
        }
    }
    cr.restore();
}

export class TrafficLightOverlay {
    /**
     * @param {object} params
     * @param {object} params.metaWindow Meta.Window
     * @param {string} params.appKey canonical app key
     * @param {object} params.profile resolved overlay profile
     * @param {object} params.styleOptions normalized style options
     * @param {string} params.buttonLayout active GNOME button-layout
     * @param {boolean} params.preferDark GNOME dark style preference
     * @param {object} params.callbacks {onResample, onFlipCorner, onDisableApp, onOpenPrefs}
     */
    constructor({
        metaWindow,
        appKey,
        profile,
        styleOptions,
        buttonLayout,
        preferDark,
        callbacks,
    }) {
        this._win = metaWindow;
        this._appKey = appKey;
        this._profile = profile;
        this._style = normalizeOptions(styleOptions);
        this._buttonLayout = buttonLayout;
        this._preferDark = preferDark;
        this._callbacks = callbacks ?? {};

        this._groupHovered = false;
        this._sampledFocused = null;
        this._sampledUnfocused = null;
        this._eraserSampledFocused = null;
        this._eraserSampledUnfocused = null;
        this._buttons = new Map();
        this._pressedKind = null;
        this._lastMaskClickTime = 0;
        this._destroyed = false;
        this._menu = null;
        this._menuManager = null;
        this._closeId = 0;

        this.actor = new St.BoxLayout({
            style_class: 'tlc-pro-overlay',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Secondary reactive cover patch placed over the opposite top corner
        // (e.g. top-right on Electron apps) to erase and block old native buttons.
        this.eraserActor = new St.Widget({
            style_class: 'tlc-pro-eraser',
            reactive: true,
            visible: false,
        });
        this.eraserActor.connect('button-press-event', (_actor, event) => this._onBackdropPress(event));

        this.actor.connect('notify::hover', () => this._syncGroupHover());
        this.actor.connect('button-press-event', (_actor, event) => this._onBackdropPress(event));

        this._buildButtons();
        this._applyMaskStyle();
        this.repaintAll();
    }

    get appKey() {
        return this._appKey;
    }

    get profile() {
        return this._profile;
    }

    updateConfig({profile, styleOptions, buttonLayout, preferDark}) {
        if (this._destroyed)
            return;
        const oldOrder = this._orderKey();
        this._profile = profile;
        this._style = normalizeOptions(styleOptions);
        this._buttonLayout = buttonLayout;
        this._preferDark = preferDark;

        if (this._orderKey() !== oldOrder)
            this._buildButtons();
        else
            this._syncButtonMetrics();

        this._applyMaskStyle();
        this.repaintAll();
    }

    setSampledColor(rgb, focused) {
        if (this._destroyed || !rgb)
            return;
        if (focused)
            this._sampledFocused = rgb;
        else
            this._sampledUnfocused = rgb;
        this._applyMaskStyle();
        this.repaintAll();
    }

    setEraserSampledColor(rgb, focused) {
        if (this._destroyed || !rgb)
            return;
        if (focused)
            this._eraserSampledFocused = rgb;
        else
            this._eraserSampledUnfocused = rgb;
        this._applyMaskStyle();
    }

    clearSampledColors() {
        this._sampledFocused = null;
        this._sampledUnfocused = null;
        this._eraserSampledFocused = null;
        this._eraserSampledUnfocused = null;
        this._applyMaskStyle();
        this.repaintAll();
    }

    hasSampledColor(focused) {
        return Boolean(focused ? this._sampledFocused : this._sampledUnfocused);
    }

    hasEraserSampledColor(focused) {
        return Boolean(focused ? this._eraserSampledFocused : this._eraserSampledUnfocused);
    }

    setGeometry({x, y, width, height, eraser}) {
        if (this._destroyed)
            return;
        this.actor.set_position(x, y);
        this.actor.set_size(width, height);
        this._syncButtonMetrics();
        if (eraser && this._profile.eraseOpposite) {
            this.eraserActor.set_position(eraser.x, eraser.y);
            this.eraserActor.set_size(eraser.width, eraser.height);
        }
    }

    setVisible(visible) {
        if (this._destroyed)
            return;
        if (this.actor.visible !== visible)
            this.actor.visible = visible;
        const showEraser = Boolean(visible && this._profile.eraseOpposite);
        if (this.eraserActor.visible !== showEraser)
            this.eraserActor.visible = showEraser;
        if (!visible)
            this._closeMenu();
    }

    onWindowStateChanged() {
        if (this._destroyed)
            return;
        this._applyMaskStyle();
        this.repaintAll();
    }

    repaintAll() {
        if (this._destroyed)
            return;
        for (const {canvas} of this._buttons.values())
            canvas.queue_repaint();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._closeMenu();
        this._buttons.clear();
        this.eraserActor.destroy();
        this.actor.destroy();
    }

    _orderKey() {
        return `${this._profile.corner}:${buttonOrderForCorner(this._buttonLayout, this._profile.corner).join(',')}`;
    }

    _buildButtons() {
        this.actor.destroy_all_children();
        this._buttons.clear();

        const order = buttonOrderForCorner(this._buttonLayout, this._profile.corner);
        // Align circles toward the window edge matching the overlay corner.
        const isRight = this._profile.corner === 'right';
        this.actor.set_x_align(isRight ? Clutter.ActorAlign.END : Clutter.ActorAlign.START);

        // Leading spacer shifts circles nicely inward from the mask edge.
        if (isRight)
            this.actor.add_child(new St.Widget({x_expand: true}));

        for (const kind of order) {
            const canvas = new St.DrawingArea({
                x_expand: true,
                y_expand: true,
            });
            canvas.connect('repaint', area => this._paintCircle(area, kind));

            const btn = new St.Button({
                style_class: `tlc-pro-btn tlc-pro-btn-${kind}`,
                reactive: true,
                track_hover: true,
                can_focus: false,
                child: canvas,
                y_align: Clutter.ActorAlign.CENTER,
            });

            btn.connect('notify::hover', () => this._syncGroupHover());
            btn.connect('button-press-event', (_b, event) => this._onButtonPress(kind, event));
            btn.connect('button-release-event', (_b, event) => this._onButtonRelease(kind, event));

            this.actor.add_child(btn);
            this._buttons.set(kind, {btn, canvas});
        }

        if (!isRight)
            this.actor.add_child(new St.Widget({x_expand: true}));

        this._syncButtonMetrics();
    }

    _syncButtonMetrics() {
        const hitW = this._style.diameter + this._style.spacing;
        const hitH = Math.max(this._style.diameter + 8, this._profile.coverHeight);
        const isRight = this._profile.corner === 'right';
        const padSide = 6;
        let idx = 0;
        for (const [, {btn, canvas}] of this._buttons) {
            btn.set_size(hitW, hitH);
            canvas.set_size(hitW, hitH);
            const marginLeft = !isRight && idx === 0 ? padSide : 0;
            const marginRight = isRight && idx === this._buttons.size - 1 ? padSide : 0;
            btn.set_style(`margin-left: ${marginLeft}px; margin-right: ${marginRight}px;`);
            idx++;
        }
    }

    _syncGroupHover() {
        if (this._destroyed)
            return;
        let hovered = this.actor.hover;
        if (!hovered) {
            for (const {btn} of this._buttons.values()) {
                if (btn.hover) {
                    hovered = true;
                    break;
                }
            }
        }
        if (hovered !== this._groupHovered) {
            this._groupHovered = hovered;
            if (!hovered)
                this._pressedKind = null;
            this.repaintAll();
        }
    }

    _activeBackdropRgb() {
        const focused = this._win.appears_focused;
        if (this._profile.maskMode === 'auto') {
            const sample = focused
                ? (this._sampledFocused ?? this._sampledUnfocused)
                : (this._sampledUnfocused ?? this._sampledFocused);
            if (sample)
                return sample;
            return this._preferDark ? {r: 34, g: 34, b: 38} : {r: 235, g: 235, b: 238};
        }
        if (this._profile.maskMode === 'custom') {
            const [r, g, b] = hexToRgbUnit(this._profile.maskColor);
            return {r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255)};
        }
        return this._preferDark ? {r: 30, g: 30, b: 34} : {r: 242, g: 242, b: 246};
    }

    _eraserBackdropRgb() {
        const focused = this._win.appears_focused;
        if (this._profile.maskMode === 'custom') {
            const [r, g, b] = hexToRgbUnit(this._profile.maskColor);
            return {r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255)};
        }
        const sample = focused
            ? (this._eraserSampledFocused ?? this._eraserSampledUnfocused)
            : (this._eraserSampledUnfocused ?? this._eraserSampledFocused);
        if (sample)
            return sample;
        return this._activeBackdropRgb();
    }

    _applyMaskStyle() {
        this.actor.remove_style_class_name('tlc-pro-overlay-pill-dark');
        this.actor.remove_style_class_name('tlc-pro-overlay-pill-light');

        // Keep eraserActor opaque with the opposite header colour and flush
        // corners so underlying native buttons are completely erased.
        const eraserRgb = this._eraserBackdropRgb();
        const oppRight = this._profile.corner === 'left';
        const eraserRadius = this._win.is_maximized()
            ? '0px'
            : (oppRight ? '0px 8px 0px 0px' : '8px 0px 0px 0px');
        this.eraserActor.set_style(
            `background-color: ${rgbToCss(eraserRgb)}; border-radius: ${eraserRadius};`);

        const mode = this._profile.maskMode;
        if (mode === 'transparent') {
            this.actor.set_style('background-color: transparent; border: none;');
            return;
        }
        if (mode === 'pill') {
            this.actor.set_style(null);
            this.actor.add_style_class_name(
                this._preferDark ? 'tlc-pro-overlay-pill-dark' : 'tlc-pro-overlay-pill-light');
            return;
        }
        const rgb = this._activeBackdropRgb();
        this.actor.set_style(`background-color: ${rgbToCss(rgb)}; border-radius: 6px;`);
    }

    _canDo(kind) {
        if (kind === 'close')
            return this._win.can_close();
        if (kind === 'minimize')
            return this._win.can_minimize();
        if (kind === 'maximize')
            return this._win.can_maximize();
        return true;
    }

    _colorFor(kind) {
        if (kind === 'close')
            return this._style.closeColor;
        if (kind === 'minimize')
            return this._style.minimizeColor;
        return this._style.maximizeColor;
    }

    _paintCircle(area, kind) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            // DrawingArea and Cairo share logical units. Clutter applies the
            // view's resource scale when it allocates the backing surface.
            const scale = Math.min(1, w / this._style.diameter, h / this._style.diameter);
            const cx = w / 2;
            const cy = h / 2;
            const radius = (this._style.diameter * scale) / 2;
            const enabled = this._canDo(kind);
            const focused = this._win.appears_focused;
            const showColored = enabled && (focused || this._groupHovered);
            const showGlyph = enabled && (this._style.symbols === 'always' || this._groupHovered);
            const darkBackdrop = isDarkColor(this._activeBackdropRgb());

            cr.arc(cx, cy, radius - 0.5 * scale, 0, TWO_PI);

            if (showColored) {
                const baseHex = this._colorFor(kind);
                const hex = this._pressedKind === kind ? darken(baseHex) : baseHex;
                const [r, g, b] = hexToRgbUnit(hex);
                cr.setSourceRGBA(r, g, b, 1);
                cr.fillPreserve();

                const ringAlpha = this._style.highContrast ? 0.55 : 0.16;
                cr.setSourceRGBA(0, 0, 0, ringAlpha);
                cr.setLineWidth(1 * scale);
                cr.stroke();
            } else {
                const grey = darkBackdrop ? 0.44 : 0.68;
                const alpha = enabled ? 0.55 : 0.25;
                cr.setSourceRGBA(grey, grey, grey, alpha);
                cr.fillPreserve();
                if (this._style.highContrast) {
                    cr.setSourceRGBA(darkBackdrop ? 1 : 0, darkBackdrop ? 1 : 0, darkBackdrop ? 1 : 0, 0.45);
                    cr.setLineWidth(1 * scale);
                    cr.stroke();
                } else {
                    cr.newPath();
                }
            }

            if (showGlyph) {
                drawGlyph(cr, kind, cx, cy, radius, {
                    maximized: this._win.is_maximized(),
                    maximizeGlyph: this._style.maximizeGlyph,
                });
            }
        } finally {
            cr.$dispose();
        }
    }

    _onBackdropPress(event) {
        const button = event.get_button();
        if (button === 3) {
            this._openContextMenu();
            return Clutter.EVENT_STOP;
        }
        if (button === 1) {
            const now = event.get_time();
            if (now - this._lastMaskClickTime < 400 && this._win.can_maximize()) {
                this._lastMaskClickTime = 0;
                this._toggleMaximize();
            } else {
                this._lastMaskClickTime = now;
                this._win.activate(global.get_current_time());
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_STOP;
    }

    _onButtonPress(kind, event) {
        const button = event.get_button();
        if (button === 3) {
            this._openContextMenu();
            return Clutter.EVENT_STOP;
        }
        if (button === 1 && this._canDo(kind)) {
            this._pressedKind = kind;
            this.repaintAll();
        }
        return Clutter.EVENT_STOP;
    }

    _onButtonRelease(kind, event) {
        const button = event.get_button();
        const wasPressed = this._pressedKind === kind;
        this._pressedKind = null;
        this.repaintAll();

        if (button !== 1 || !wasPressed || !this._canDo(kind))
            return Clutter.EVENT_STOP;

        const entry = this._buttons.get(kind);
        if (!entry?.btn.hover)
            return Clutter.EVENT_STOP;

        this.activateAction(kind, event.get_state());
        return Clutter.EVENT_STOP;
    }

    /**
     * Executes a traffic-light button action on the target window.
     *
     * @param {'close'|'minimize'|'maximize'} kind button kind
     * @param {number} [modifiers] Clutter modifier bitmask
     */
    activateAction(kind, modifiers = 0) {
        if (this._destroyed || !this._canDo(kind))
            return;
        const ts = global.get_current_time();
        if (kind === 'close') {
            this._win.delete(ts);
        } else if (kind === 'minimize') {
            this._win.minimize();
        } else if (kind === 'maximize') {
            const altOrShift = (modifiers & (Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SHIFT_MASK)) !== 0;
            if (altOrShift)
                this._toggleFullscreen();
            else
                this._toggleMaximize();
        }
    }

    _toggleMaximize() {
        if (this._win.is_maximized())
            this._win.unmaximize();
        else
            this._win.maximize();
        this._win.activate(global.get_current_time());
    }

    _toggleFullscreen() {
        if (this._win.is_fullscreen())
            this._win.unmake_fullscreen();
        else
            this._win.make_fullscreen();
    }

    _tileHalf(side) {
        if (!this._win.can_maximize())
            return;
        const area = this._win.get_work_area_current_monitor();
        if (this._win.is_maximized())
            this._win.unmaximize();
        const halfW = Math.floor(area.width / 2);
        const x = side === 'left' ? area.x : area.x + halfW;
        const w = side === 'left' ? halfW : area.width - halfW;
        this._win.move_resize_frame(true, x, area.y, w, area.height);
        this._win.activate(global.get_current_time());
    }

    _openContextMenu() {
        this._closeMenu();
        const menu = new PopupMenu.PopupMenu(this.actor, 0.0, St.Side.TOP);
        this._menu = menu;
        this._menuManager = new PopupMenu.PopupMenuManager(this.actor);
        this._menuManager.addMenu(menu);
        Main.uiGroup.add_child(menu.actor);

        if (this._win.can_maximize()) {
            menu.addAction(
                this._win.is_maximized() ? 'Restore Window' : 'Maximize Window',
                () => this._toggleMaximize());
            menu.addAction('Tile Left Half', () => this._tileHalf('left'));
            menu.addAction('Tile Right Half', () => this._tileHalf('right'));
        }
        menu.addAction(
            this._win.is_fullscreen() ? 'Exit Fullscreen' : 'Enter Fullscreen',
            () => this._toggleFullscreen());

        const aboveItem = new PopupMenu.PopupSwitchMenuItem('Always on Top', this._win.is_above());
        aboveItem.connect('toggled', (_item, state) => {
            if (state)
                this._win.make_above();
            else
                this._win.unmake_above();
        });
        menu.addMenuItem(aboveItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        if (this._profile.maskMode === 'auto') {
            menu.addAction('Resample Titlebar Color', () =>
                this._callbacks.onResample?.(this._win));
        }

        const otherCorner = this._profile.corner === 'left' ? 'Right' : 'Left';
        menu.addAction(`Move Overlay to Top-${otherCorner}`, () =>
            this._callbacks.onFlipCorner?.(this._appKey, this._profile.corner === 'left' ? 'right' : 'left'));

        const eraseLabel = this._profile.eraseOpposite
            ? `Show Original Top-${otherCorner} Buttons`
            : `Erase Original Top-${otherCorner} Buttons`;
        menu.addAction(eraseLabel, () =>
            this._callbacks.onToggleEraseOpposite?.(this._appKey, !this._profile.eraseOpposite));

        if (this._appKey) {
            menu.addAction(`Hide Overlay for "${this._appKey}"`, () =>
                this._callbacks.onDisableApp?.(this._appKey));
        }

        menu.addAction('Traffic Light Pro Settings…', () =>
            this._callbacks.onOpenPrefs?.());

        menu.connect('menu-closed', () => {
            if (this._menu !== menu || this._closeId)
                return;
            this._closeId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._closeId = 0;
                this._closeMenu();
                return GLib.SOURCE_REMOVE;
            });
        });
        menu.open();
    }

    _closeMenu() {
        if (this._closeId) {
            GLib.source_remove(this._closeId);
            this._closeId = 0;
        }
        if (this._menu) {
            const menu = this._menu;
            this._menu = null;
            this._menuManager.removeMenu(menu);
            this._menuManager = null;
            menu.destroy();
        }
    }
}
