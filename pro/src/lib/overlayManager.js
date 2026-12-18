// SPDX-License-Identifier: GPL-2.0-or-later
//
// Manages compositor traffic-light overlays in global.window_group, keeping
// every overlay z-ordered directly above its MetaWindowActor, synchronized
// with window geometry/focus/workspaces/overview, and auto-sampling titlebar
// colors so underlying unstyled app buttons are cleanly overwritten.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {sampleWindowTitlebarColor} from './colorSampler.js';
import {computeOverlayGeometry, resolveWindowOverlay} from './windowMatch.js';
import {TrafficLightOverlay} from './trafficLightActor.js';

function snapshotMetaWindow(win) {
    const rect = win.get_frame_rect();
    return {
        wmClass: win.get_wm_class() ?? '',
        wmClassInstance: win.get_wm_class_instance() ?? '',
        gtkApplicationId: win.get_gtk_application_id() ?? '',
        sandboxedAppId: win.get_sandboxed_app_id() ?? '',
        clientType: win.get_client_type() === Meta.WindowClientType.X11 ? 'x11' : 'wayland',
        decorated: Boolean(win.decorated),
        isNormal: win.get_window_type() === Meta.WindowType.NORMAL,
        overrideRedirect: win.is_override_redirect(),
        skipTaskbar: win.is_skip_taskbar(),
        width: rect.width,
        height: rect.height,
    };
}

export class OverlayManager {
    /**
     * @param {object} params
     * @param {Function} params.getConfig returns complete overlay/style config snapshot
     * @param {Function} params.onUpdateAppRule (appKey, patch) => void
     * @param {Function} params.onOpenPrefs () => void
     * @param {Function} params.onDetectedWindowsChanged (jsonString) => void
     */
    constructor({getConfig, onUpdateAppRule, onOpenPrefs, onDetectedWindowsChanged}) {
        this._getConfig = getConfig;
        this._onUpdateAppRule = onUpdateAppRule;
        this._onOpenPrefs = onOpenPrefs;
        this._onDetectedWindowsChanged = onDetectedWindowsChanged;

        // Map<Meta.Window, {actor, overlay, signalIds, sampleTimers, sampleSeq, profile, appKey, lastGeom}>
        this._entries = new Map();
        this._globalSignals = [];
        this._grabActive = false;
        this._publishTimerId = 0;
        this._lastPublishedJson = '';
        this._destroyed = false;

        this._connectGlobalSignals();
        this.reconcileAll();
    }

    _connect(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        this._globalSignals.push({obj, id});
    }

    _connectGlobalSignals() {
        this._connect(global.window_manager, 'map', (_wm, windowActor) => {
            const win = windowActor?.get_meta_window?.();
            if (win)
                this._reconcileWindow(win, windowActor, {freshMap: true});
            this._schedulePublishDetected();
        });
        this._connect(global.window_manager, 'destroy', (_wm, windowActor) => {
            const win = windowActor?.get_meta_window?.();
            if (win)
                this._removeWindow(win);
            this._schedulePublishDetected();
        });
        this._connect(global.window_manager, 'minimize', (_wm, windowActor) => {
            const win = windowActor?.get_meta_window?.();
            if (win)
                this._syncWindowVisibility(win);
        });
        this._connect(global.window_manager, 'unminimize', (_wm, windowActor) => {
            const win = windowActor?.get_meta_window?.();
            if (win)
                this._syncWindow(win);
        });
        this._connect(global.display, 'restacked', () => this._syncAllStacking());
        this._connect(global.display, 'notify::focus-window', () => {
            this._syncAllStacking();
            this._schedulePublishDetected();
        });
        this._connect(global.display, 'grab-op-begin', () => {
            this._grabActive = true;
        });
        this._connect(global.display, 'grab-op-end', () => {
            this._grabActive = false;
            this._syncAllPositionsAndVisibility();
            for (const win of this._entries.keys())
                this._scheduleColorSamples(win, [160]);
        });
        this._connect(global.workspace_manager, 'active-workspace-changed', () => {
            this._syncAllPositionsAndVisibility();
        });
        this._connect(Main.overview, 'showing', () => this._syncAllPositionsAndVisibility());
        this._connect(Main.overview, 'hidden', () => {
            this._syncAllPositionsAndVisibility();
            this._syncAllStacking();
        });
        this._connect(Main.sessionMode, 'updated', () => this._syncAllPositionsAndVisibility());
        this._connect(Main.layoutManager, 'monitors-changed', () =>
            this.reconcileAll({resampleColors: true}));
        this._connect(global.display, 'window-entered-monitor', (_display, _monitor, win) => {
            this._syncWindow(win);
            this._scheduleColorSamples(win, [180, 600]);
        });
        const themeCtx = St.ThemeContext.get_for_stage(global.stage);
        this._connect(themeCtx, 'notify::scale-factor', () => {
            this.reconcileAll({resampleColors: true});
        });
    }

    reconcileAll({resampleColors = false} = {}) {
        if (this._destroyed)
            return;
        const actors = global.get_window_actors();
        const seen = new Set();
        for (const windowActor of actors) {
            const win = windowActor?.get_meta_window?.();
            if (!win)
                continue;
            seen.add(win);
            this._reconcileWindow(win, windowActor, {resampleColors});
        }
        for (const win of [...this._entries.keys()]) {
            if (!seen.has(win))
                this._removeWindow(win);
        }
        this._syncAllStacking();
        this._schedulePublishDetected();
    }

    /**
     * Looks up the active TrafficLightOverlay for a Meta.Window (useful for tests).
     *
     * @param {object} win Meta.Window
     * @returns {TrafficLightOverlay|null}
     */
    getOverlayForWindow(win) {
        return this._entries.get(win)?.overlay ?? null;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._publishTimerId) {
            GLib.source_remove(this._publishTimerId);
            this._publishTimerId = 0;
        }
        for (const {obj, id} of this._globalSignals) {
            try {
                obj.disconnect(id);
            } catch {
                // Ignore if already disposed
            }
        }
        this._globalSignals.length = 0;
        for (const win of [...this._entries.keys()])
            this._removeWindow(win);
    }

    _reconcileWindow(win, windowActor, {freshMap = false, resampleColors = false} = {}) {
        const cfg = this._getConfig();
        const snap = snapshotMetaWindow(win);
        const decision = resolveWindowOverlay(snap, cfg);

        if (!decision.overlay) {
            this._removeWindow(win);
            return;
        }

        const existing = this._entries.get(win);
        if (existing) {
            const maskChanged = existing.profile.maskMode !== decision.profile.maskMode
                || existing.profile.corner !== decision.profile.corner
                || existing.profile.offsetX !== decision.profile.offsetX
                || existing.profile.offsetY !== decision.profile.offsetY
                || existing.profile.maximizedOffsetY !== decision.profile.maximizedOffsetY
                || existing.profile.coverHeight !== decision.profile.coverHeight
                || existing.profile.eraseOffsetX !== decision.profile.eraseOffsetX
                || existing.profile.eraseOffsetY !== decision.profile.eraseOffsetY
                || existing.profile.coverWidth !== decision.profile.coverWidth
                || existing.profile.eraseOpposite !== decision.profile.eraseOpposite
                || existing.profile.eraseWidth !== decision.profile.eraseWidth
                || existing.profile.eraseHeight !== decision.profile.eraseHeight;

            existing.windowActor = windowActor;
            existing.profile = decision.profile;
            existing.appKey = decision.appKey;
            existing.overlay.updateConfig({
                profile: decision.profile,
                styleOptions: cfg.styleOptions,
                buttonLayout: cfg.buttonLayout,
                preferDark: cfg.preferDark,
            });
            this._syncWindow(win);
            if (resampleColors || maskChanged) {
                existing.overlay.clearSampledColors();
                this._scheduleColorSamples(win, [180]);
            }
            return;
        }

        const overlay = new TrafficLightOverlay({
            metaWindow: win,
            appKey: decision.appKey,
            profile: decision.profile,
            styleOptions: cfg.styleOptions,
            buttonLayout: cfg.buttonLayout,
            preferDark: cfg.preferDark,
            callbacks: {
                onResample: targetWin => {
                    const ent = this._entries.get(targetWin);
                    if (ent) {
                        ent.overlay.clearSampledColors();
                        this._scheduleColorSamples(targetWin, [80]);
                    }
                },
                onFlipCorner: (appKey, nextCorner) => {
                    if (appKey)
                        this._onUpdateAppRule?.(appKey, {corner: nextCorner});
                },
                onToggleEraseOpposite: (appKey, nextErase) => {
                    if (appKey)
                        this._onUpdateAppRule?.(appKey, {eraseOpposite: nextErase});
                },
                onDisableApp: appKey => {
                    if (appKey)
                        this._onUpdateAppRule?.(appKey, {mode: 'off'});
                },
                onOpenPrefs: () => this._onOpenPrefs?.(),
            },
        });

        global.window_group.add_child(overlay.eraserActor);
        global.window_group.add_child(overlay.actor);
        if (windowActor.get_parent() === global.window_group) {
            global.window_group.set_child_above_sibling(overlay.eraserActor, windowActor);
            global.window_group.set_child_above_sibling(overlay.actor, overlay.eraserActor);
        }

        const signalIds = [];
        const watch = (target, sig, fn) => {
            signalIds.push({obj: target, id: target.connect(sig, fn)});
        };

        watch(win, 'position-changed', () => this._syncWindow(win));
        watch(win, 'size-changed', () => this._syncWindow(win));
        watch(win, 'workspace-changed', () => this._syncWindowVisibility(win));
        watch(win, 'notify::minimized', () => this._syncWindowVisibility(win));
        watch(win, 'notify::fullscreen', () => this._syncWindowVisibility(win));
        watch(win, 'notify::maximized-horizontally', () => this._onMaximizeChanged(win));
        watch(win, 'notify::maximized-vertically', () => this._onMaximizeChanged(win));
        watch(win, 'notify::appears-focused', () => this._onFocusChanged(win));
        watch(win, 'notify::wm-class', () => this._reconcileWindow(win, windowActor));
        watch(win, 'unmanaged', () => this._removeWindow(win));
        watch(windowActor, 'notify::visible', () => this._syncWindowVisibility(win));
        watch(windowActor, 'destroy', () => this._removeWindow(win));

        this._entries.set(win, {
            windowActor,
            overlay,
            signalIds,
            sampleTimers: new Set(),
            sampleSeq: 0,
            profile: decision.profile,
            appKey: decision.appKey,
            lastGeom: null,
        });

        this._syncWindow(win);
        if (decision.profile.maskMode === 'auto' || decision.profile.eraseOpposite) {
            // Sample twice on fresh map so slow-hydrating Electron/Chrome apps
            // finish painting their real titlebar background.
            this._scheduleColorSamples(win, freshMap ? [260, 950] : [140]);
        }
    }

    _removeWindow(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        this._entries.delete(win);
        this._cancelSamples(entry);
        for (const {obj, id} of entry.signalIds) {
            try {
                obj.disconnect(id);
            } catch {
                // Target may already be finalized
            }
        }
        entry.signalIds.length = 0;
        entry.overlay.destroy();
    }

    _onFocusChanged(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        entry.overlay.onWindowStateChanged();
        const needsMain = entry.profile.maskMode === 'auto' && !entry.overlay.hasSampledColor(win.appears_focused);
        const needsEraser = entry.profile.eraseOpposite && !entry.overlay.hasEraserSampledColor(win.appears_focused);
        if (needsMain || needsEraser)
            this._scheduleColorSamples(win, [180]);
    }

    _onMaximizeChanged(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        this._syncWindow(win);
        entry.overlay.onWindowStateChanged();
        if (entry.profile.maskMode === 'auto' || entry.profile.eraseOpposite)
            this._scheduleColorSamples(win, [220]);
    }

    _shouldBeVisible(win, windowActor) {
        if (Main.overview.visible || Main.sessionMode.isLocked)
            return false;
        if (!windowActor || !windowActor.visible)
            return false;
        if (win.minimized || win.is_fullscreen() || win.is_hidden())
            return false;
        if (!win.showing_on_its_workspace())
            return false;
        const rect = win.get_frame_rect();
        return rect.width >= 220 && rect.height >= 120;
    }

    _syncWindowVisibility(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        this._syncWindow(win);
    }

    _syncWindow(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        const visible = this._shouldBeVisible(win, entry.windowActor);
        entry.overlay.setVisible(visible);
        if (!visible) {
            entry.lastGeom = null;
            this._cancelSamples(entry);
            return;
        }

        const rect = win.get_frame_rect();
        const geom = computeOverlayGeometry(rect, entry.profile, win.is_maximized());
        const monitor = win.get_monitor();
        const moved = entry.monitor !== monitor;
        if (moved)
            entry.overlay.clearSampledColors();
        const previous = entry.lastGeom;
        if (moved || !previous || previous.x !== geom.x || previous.y !== geom.y ||
            previous.width !== geom.width || previous.height !== geom.height ||
            previous.eraser?.x !== geom.eraser?.x || entry.frameWidth !== rect.width)
            this._scheduleColorSamples(win, [180, 650]);
        entry.monitor = monitor;
        entry.frameWidth = rect.width;
        entry.lastGeom = geom;
        entry.overlay.setGeometry(geom);
    }

    _syncAllPositionsAndVisibility() {
        for (const win of this._entries.keys())
            this._syncWindow(win);
    }

    _syncAllStacking() {
        for (const entry of this._entries.values()) {
            const {overlay, windowActor} = entry;
            if (windowActor.get_parent() !== global.window_group)
                continue;
            if (overlay.eraserActor.get_parent() === global.window_group)
                global.window_group.set_child_above_sibling(overlay.eraserActor, windowActor);
            if (overlay.actor.get_parent() === global.window_group) {
                const below = overlay.eraserActor.get_parent() === global.window_group
                    ? overlay.eraserActor
                    : windowActor;
                global.window_group.set_child_above_sibling(overlay.actor, below);
            }
        }
    }

    _cancelSamples(entry) {
        entry.sampleSeq++;
        for (const id of entry.sampleTimers)
            GLib.source_remove(id);
        entry.sampleTimers.clear();
    }

    _scheduleColorSamples(win, delaysMs) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        this._cancelSamples(entry);
        if (this._grabActive || !entry.overlay.actor.visible ||
            (entry.profile.maskMode !== 'auto' && !entry.profile.eraseOpposite))
            return;
        for (const delay of delaysMs) {
            const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, delay, () => {
                entry.sampleTimers.delete(tid);
                this._runColorSample(win);
                return GLib.SOURCE_REMOVE;
            });
            entry.sampleTimers.add(tid);
        }
    }

    async _runColorSample(win) {
        const entry = this._entries.get(win);
        if (!entry || this._destroyed || this._grabActive)
            return;
        if (entry.profile.maskMode !== 'auto' && !entry.profile.eraseOpposite)
            return;
        if (!this._shouldBeVisible(win, entry.windowActor))
            return;
        if (!entry.lastGeom)
            this._syncWindow(win);
        const mainPoints = entry.lastGeom?.samplePoints ?? [];
        const eraserPoints = entry.lastGeom?.eraser?.samplePoints ?? [];
        if (mainPoints.length === 0 && eraserPoints.length === 0)
            return;

        const seq = ++entry.sampleSeq;
        const focusedAtStart = win.appears_focused;

        const valid = () => !this._destroyed && !this._grabActive &&
            this._entries.get(win) === entry && entry.sampleSeq === seq &&
            win.appears_focused === focusedAtStart && this._shouldBeVisible(win, entry.windowActor);
        const deps = {Clutter, Shell, tray: Main.messageTray, valid};
        let mainRgb = null;
        if (entry.profile.maskMode === 'auto' && mainPoints.length > 0)
            mainRgb = await sampleWindowTitlebarColor(deps, entry.windowActor, mainPoints);

        let eraserRgb = null;
        if (valid() && entry.profile.eraseOpposite && eraserPoints.length > 0)
            eraserRgb = await sampleWindowTitlebarColor(deps, entry.windowActor, eraserPoints);

        if (!valid())
            return;
        if (mainRgb)
            entry.overlay.setSampledColor(mainRgb, focusedAtStart);
        if (eraserRgb)
            entry.overlay.setEraserSampledColor(eraserRgb, focusedAtStart);
    }

    _schedulePublishDetected() {
        if (this._destroyed || !this._onDetectedWindowsChanged)
            return;
        if (this._publishTimerId)
            return;
        this._publishTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 300, () => {
            this._publishTimerId = 0;
            this._publishDetectedNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _publishDetectedNow() {
        if (this._destroyed || !this._onDetectedWindowsChanged)
            return;
        const cfg = this._getConfig();
        const byKey = new Map();
        for (const windowActor of global.get_window_actors()) {
            const win = windowActor?.get_meta_window?.();
            if (!win)
                continue;
            const snap = snapshotMetaWindow(win);
            const decision = resolveWindowOverlay(snap, cfg);
            if (!decision.appKey || decision.reason === 'unsupported')
                continue;
            if (!byKey.has(decision.appKey)) {
                byKey.set(decision.appKey, {
                    appKey: decision.appKey,
                    overlaid: decision.overlay,
                    reason: decision.reason,
                    corner: decision.profile?.corner ?? null,
                    eraseOpposite: Boolean(decision.profile?.eraseOpposite),
                    presetKey: decision.profile?.presetKey ?? null,
                });
            }
        }
        const list = [...byKey.values()].sort((a, b) => a.appKey.localeCompare(b.appKey));
        const json = JSON.stringify(list);
        if (json !== this._lastPublishedJson) {
            this._lastPublishedJson = json;
            this._onDetectedWindowsChanged(json);
        }
    }
}
