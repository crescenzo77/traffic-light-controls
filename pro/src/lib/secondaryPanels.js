// SPDX-License-Identifier: GPL-2.0-or-later
//
// Menu bar on every monitor, as macOS does with extended displays. GNOME's own
// top bar exists only on the primary monitor, so each other monitor gets a
// matching bar along its top edge. Like the real panel it reserves its space,
// so maximized windows sit below it, and it hides while a window on that
// monitor is fullscreen. It shows the focused app's menus and a clock. Bars on
// monitors without the focused window are dimmed until the pointer is over them.

import Clutter from 'gi://Clutter';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {INACTIVE_OPACITY, secondaryMenuWidth} from './monitorLayout.js';

export class SecondaryMenuPanel {
    /**
     * @param {{index: number, x: number, y: number, width: number}} monitor
     */
    constructor(monitor) {
        this.monitorIndex = monitor.index;
        this._active = true;
        this._menuOpen = false;

        // The #panel name gives the bar the shell theme's top-bar look.
        this.actor = new St.Widget({
            name: 'panel',
            style_class: 'tlc-pro-secondary-panel',
            reactive: true,
            track_hover: true,
            layout_manager: new Clutter.BinLayout(),
        });
        this.actor.connect('notify::hover', () => this._syncOpacity());

        this.menuBox = new St.BoxLayout({
            style_class: 'tlc-pro-menubar',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.actor.add_child(this.menuBox);

        this._clockLabel = new St.Label({
            style_class: 'clock',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._clockBin = new St.Bin({
            style_class: 'panel-button',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.FILL,
            child: this._clockLabel,
        });
        this.actor.add_child(this._clockBin);

        this._clock = new GnomeDesktop.WallClock();
        this._clockBinding = this._clock.bind_property('clock', this._clockLabel, 'text',
            GObject.BindingFlags.SYNC_CREATE);

        this.setGeometry(monitor);
        Main.layoutManager.addChrome(this.actor, {affectsStruts: true, trackFullscreen: true});
    }

    setGeometry(monitor) {
        this._width = monitor.width;
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.set_size(monitor.width, Main.panel.height);
    }

    /**
     * @returns {number} width available for the menu strip
     */
    measureMenuWidth() {
        const [, clockW] = this._clockBin.get_preferred_width(-1);
        return secondaryMenuWidth(this._width, clockW);
    }

    setActive(active) {
        this._active = active;
        this._syncOpacity();
    }

    setMenuOpen(open) {
        this._menuOpen = open;
        this._syncOpacity();
    }

    _syncOpacity() {
        const full = this._active || this._menuOpen || this.actor.hover;
        this.actor.opacity = full ? 255 : INACTIVE_OPACITY;
    }

    destroy() {
        this._clockBinding?.unbind();
        this._clockBinding = null;
        this._clock = null;
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}
