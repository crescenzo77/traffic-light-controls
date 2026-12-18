// SPDX-License-Identifier: GPL-2.0-or-later
//
// Self-contained focused-app menu bar placed in the free space between the
// workspace indicator (activities) and the centered clock in Main.panel._leftBox.
//
// Strict layout guarantees:
//   - Never styles or relocates the workspace indicator, clock, right indicators or dock.
//   - Measures the real pixel gap before Main.panel._centerBox and collapses
//     Full -> Overflow (⋯) -> Compact (<App> ▾) -> Hidden before displacing anything.
//   - Discards stale async D-Bus menu replies across focus transitions.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {
    CanonicalRegistrar,
    MenuSession,
    ShortcutDispatcher,
    activateCanonicalDbusMenuItem,
    activateGtkAction,
    fetchCanonicalDbusMenu,
    fetchGtkWindowMenus,
} from './dbusMenuBridge.js';
import {findShortcutProfile, planPanelBarLayout} from './menuProfiles.js';
import {INACTIVE_OPACITY, activeMonitorIndex, secondaryMonitorIndices} from './monitorLayout.js';
import {SecondaryMenuPanel} from './secondaryPanels.js';

// Shell 51 replaced PopupAnimation with an options object.
const NO_ANIMATION = parseInt(PACKAGE_VERSION, 10) >= 51 ? {animate: false} : 0;

const GAP_SAFETY_PX = 16;
const COMPACT_FALLBACK_PX = 120;
const OVERFLOW_BTN_PX = 34;

function isTrackableWindow(win) {
    if (!win)
        return false;
    if (win.get_window_type() !== Meta.WindowType.NORMAL)
        return false;
    if (win.is_override_redirect() || win.is_skip_taskbar())
        return false;
    return true;
}

function appNameForWindow(win) {
    const tracker = Shell.WindowTracker.get_default();
    const app = tracker.get_window_app(win);
    if (app) {
        const name = app.get_name?.();
        if (name)
            return name;
    }
    return win.get_wm_class() || win.get_title() || 'Application';
}

function tileWindowHalf(win, side) {
    if (!win?.can_maximize?.())
        return;
    const area = win.get_work_area_current_monitor();
    if (win.is_maximized())
        win.unmaximize();
    const halfW = Math.floor(area.width / 2);
    const x = side === 'left' ? area.x : area.x + halfW;
    const w = side === 'left' ? halfW : area.width - halfW;
    win.move_resize_frame(true, x, area.y, w, area.height);
    win.activate(global.get_current_time());
}

export class AppMenuBar {
    /**
     * @param {object} params
     * @param {Function} params.getConfig returns appmenu settings snapshot
     */
    constructor({getConfig}) {
        this._getConfig = getConfig;
        this._destroyed = false;
        this._focusGen = 0;
        this._activeWindow = null;
        this._activeModel = null; // {win, app, appName, source, sourceLabel, menus, appItems, dbusTarget, gtkTarget}
        this._signals = [];
        this._openMenu = null;
        this._layoutIdleId = 0;
        // Bumped whenever the menu model or config changes, so views know to rebuild.
        this._modelGen = 0;
        this._panelsKey = '';

        this._registrar = new CanonicalRegistrar(() => this._refreshForFocusedWindow());
        this._session = null;
        this._refreshId = 0;
        this._shortcuts = new ShortcutDispatcher(win =>
            !this._destroyed && !Main.sessionMode.isLocked && !Main.overview.visible &&
            global.display.focus_window === win && this._activeWindow === win &&
            this._getConfig().enabled && this._getConfig().shortcutProfiles);

        this._container = new St.BoxLayout({
            style_class: 'tlc-pro-menubar',
            reactive: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Insert right after the activities indicator in _leftBox without moving anything else.
        const leftBox = Main.panel._leftBox;
        const activities = Main.panel.statusArea?.activities?.container ?? null;
        const idx = activities && activities.get_parent() === leftBox
            ? leftBox.get_children().indexOf(activities) + 1
            : leftBox.get_n_children();
        leftBox.insert_child_at_index(this._container, idx);

        // One view per monitor showing the same focused-app menus: this one in
        // GNOME's top bar on the primary monitor, the others in
        // SecondaryMenuPanel bars (macOS's menu bar on every display).
        this._primaryView = this._makeView({
            container: this._container,
            isPrimary: true,
            monitorIndex: () => Main.layoutManager.primaryIndex,
            measure: () => this._measureAvailableWidth(),
            setActive: active => {
                this._container.opacity = active ? 255 : INACTIVE_OPACITY;
            },
            panel: null,
        });
        this._views = [this._primaryView];

        this._connectSignals();
        this.reconcileConfig();
    }

    _connect(obj, sig, fn) {
        if (!obj)
            return;
        const id = obj.connect(sig, fn);
        this._signals.push({obj, id});
    }

    _connectSignals() {
        this._connect(global.display, 'notify::focus-window', () => this._refreshForFocusedWindow());
        this._connect(Main.overview, 'showing', () => {
            this._shortcuts.cancel();
            this._syncVisibility();
        });
        this._connect(Main.overview, 'hidden', () => {
            this._syncVisibility();
            this._scheduleLayout();
        });
        this._connect(Main.sessionMode, 'updated', () => this._refreshForFocusedWindow());
        this._connect(Main.panel, 'notify::allocation', () => this._scheduleLayout());
        this._connect(Main.panel._centerBox, 'notify::allocation', () => this._scheduleLayout());
        this._connect(Main.panel._leftBox, 'notify::allocation', () => this._scheduleLayout());
        this._connect(Main.layoutManager, 'monitors-changed', () => this._syncSecondaryPanels());
        this._connect(Main.panel, 'notify::height', () => this._syncSecondaryPanels());
        this._connect(global.display, 'window-entered-monitor', (_display, _index, win) => {
            if (win === global.display.focus_window)
                this._syncActiveMonitor();
        });
    }

    _makeView({container, isPrimary, monitorIndex, measure, setActive, panel}) {
        return {
            container,
            isPrimary,
            monitorIndex,
            measure,
            setActive,
            panel,
            menuManager: new PopupMenu.PopupMenuManager(container),
            entries: [], // [{btn, menu}]
            signature: null,
        };
    }

    /**
     * Adds or removes the bars on non-primary monitors to match the monitor
     * layout and the appmenu-all-monitors setting.
     */
    _syncSecondaryPanels() {
        if (this._destroyed)
            return;
        const cfg = this._getConfig();
        const lm = Main.layoutManager;
        const indices = cfg.enabled && cfg.allMonitors
            ? secondaryMonitorIndices(lm.monitors, lm.primaryIndex)
            : [];
        const monitors = indices.map(i => lm.monitors[i]);
        const key = JSON.stringify([
            Main.panel.height,
            ...monitors.map(m => [m.index, m.x, m.y, m.width, m.height]),
        ]);
        if (key === this._panelsKey)
            return;
        this._panelsKey = key;

        for (const view of this._views.slice(1)) {
            this._clearView(view);
            view.panel.destroy();
        }
        this._views = [this._primaryView];
        for (const monitor of monitors) {
            const panel = new SecondaryMenuPanel(monitor);
            this._views.push(this._makeView({
                container: panel.menuBox,
                isPrimary: false,
                monitorIndex: () => panel.monitorIndex,
                measure: () => panel.measureMenuWidth(),
                setActive: active => panel.setActive(active),
                panel,
            }));
        }
        this._syncActiveMonitor();
        this._scheduleLayout();
    }

    /**
     * Shows the bar on the focused window's monitor at full strength and dims
     * the others, as macOS does.
     */
    _syncActiveMonitor() {
        if (this._destroyed)
            return;
        const win = global.display.focus_window;
        const active = activeMonitorIndex(win ? win.get_monitor() : null, Main.layoutManager.primaryIndex);
        const single = this._views.length <= 1;
        for (const view of this._views)
            view.setActive(single || view.monitorIndex() === active);
    }

    _hideAllMenus() {
        for (const view of this._views)
            view.container.visible = false;
    }

    reconcileConfig() {
        if (this._destroyed)
            return;
        const cfg = this._getConfig();
        if (cfg.enabled && cfg.dbusRegistrar)
            this._registrar.start();
        else
            this._registrar.stop();

        this._modelGen++;
        this._syncSecondaryPanels();
        if (!cfg.enabled) {
            this._cancelRefresh();
            this._activeWindow = null;
            this._activeModel = null;
            this._clearButtons();
            this._hideAllMenus();
            return;
        }
        this._refreshForFocusedWindow();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cancelRefresh();
        if (this._layoutIdleId) {
            GLib.source_remove(this._layoutIdleId);
            this._layoutIdleId = 0;
        }
        for (const {obj, id} of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                // Ignore disposed targets
            }
        }
        this._signals.length = 0;
        this._clearButtons();
        for (const view of this._views.slice(1))
            view.panel.destroy();
        this._views = [];
        this._registrar.stop();
        this._shortcuts.destroy();
        this._container.destroy();
    }

    _shouldShowPanel() {
        const cfg = this._getConfig();
        if (!cfg.enabled)
            return false;
        if (Main.overview.visible || Main.sessionMode?.isLocked)
            return false;
        return Boolean(this._activeWindow && this._activeModel);
    }

    _syncVisibility() {
        if (this._destroyed)
            return;
        const show = this._shouldShowPanel();
        if (!show) {
            this._closeOpenMenu();
            this._hideAllMenus();
            return;
        }
        this._scheduleLayout();
    }

    _cancelRefresh() {
        this._focusGen++;
        this._shortcuts.cancel();
        this._session?.close();
        this._session = null;
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
    }

    _scheduleRefresh() {
        if (this._destroyed || this._refreshId)
            return;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._refreshId = 0;
            this._refreshForFocusedWindow();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _refreshForFocusedWindow() {
        if (this._destroyed)
            return;
        this._cancelRefresh();
        const cfg = this._getConfig();
        if (!cfg.enabled || Main.sessionMode.isLocked) {
            this._activeWindow = null;
            this._activeModel = null;
            this._clearButtons();
            this._hideAllMenus();
            return;
        }

        this._syncActiveMonitor();
        const win = global.display.focus_window;
        if (!isTrackableWindow(win)) {
            this._focusGen++;
            this._modelGen++;
            this._activeWindow = null;
            this._activeModel = null;
            this._clearButtons();
            this._hideAllMenus();
            return;
        }

        const gen = this._focusGen;
        const session = new MenuSession(() => this._scheduleRefresh());
        this._session = session;
        this._activeWindow = win;
        const tracker = Shell.WindowTracker.get_default();
        const app = tracker.get_window_app(win);
        const appName = appNameForWindow(win);

        // Immediately clear stale menu from the previous window while resolving
        // the newly focused app's real menus.
        const initialModel = {
            win,
            app,
            appName,
            source: 'window-only',
            sourceLabel: '',
            appItems: [],
            menus: [],
            dbusTarget: null,
            gtkTarget: null,
        };
        if (this._activeModel?.win !== win) {
            this._activeModel = initialModel;
            this._modelGen++;
            this._rebuildBar();
        }

        const resolved = await this._resolveMenusForWindow(win, app, appName, cfg, session);
        if (this._destroyed || gen !== this._focusGen || global.display.focus_window !== win)
            return;

        this._activeModel = resolved;
        this._modelGen++;
        this._rebuildBar();
    }

    async _resolveMenusForWindow(win, app, appName, cfg, session) {
        const base = {
            win,
            app,
            appName,
            source: 'window-only',
            sourceLabel: '',
            appItems: [],
            menus: [],
            dbusTarget: null,
            gtkTarget: null,
        };

        // 1. Real GTK org.gtk.Menus (menubar/appmenu) or org.gtk.Actions
        const gtkRes = await fetchGtkWindowMenus(win, {includeGtkActions: cfg.gtkActions, session});
        if (session.closed || global.display.focus_window !== win)
            return base;
        if (gtkRes && (gtkRes.menus.length > 0 || gtkRes.appItems.length > 0)) {
            const isFullBar = gtkRes.source === 'gtk-menubar';
            base.source = gtkRes.source;
            base.sourceLabel = isFullBar ? 'Exported GTK menu' : 'Exported GTK actions';
            base.appItems = gtkRes.appItems;
            base.menus = gtkRes.menus;
            base.gtkTarget = {
                busName: gtkRes.busName,
                appPath: gtkRes.appPath,
                winPath: gtkRes.winPath,
            };
            // If a modern GTK4 app only exported a few app.* actions (like Ptyxis),
            // keep the real exported actions and optionally append non-duplicate
            // built-in shortcut menus only if user enabled shortcut profiles.
            if (!isFullBar && cfg.shortcutProfiles) {
                const prof = findShortcutProfile([
                    win.get_wm_class(),
                    win.get_wm_class_instance(),
                    win.get_gtk_application_id(),
                    win.get_sandboxed_app_id(),
                ]);
                if (prof) {
                    const existingTitles = new Set(base.menus.map(m => m.title));
                    for (const m of prof.menus) {
                        if (!existingTitles.has(m.title))
                            base.menus.push({title: m.title, items: m.items, isShortcutSection: true});
                    }
                }
            }
            return base;
        }

        // 2. Real Canonical DBusMenu export (Qt, Electron X11, GTK3 appmenu-module)
        if (cfg.dbusRegistrar) {
            const regTarget = this._registrar.findForWindow(win);
            if (regTarget) {
                const dbusRes = await fetchCanonicalDbusMenu(regTarget, session);
                if (session.closed || global.display.focus_window !== win)
                    return base;
                if (dbusRes && dbusRes.menus.length > 0) {
                    base.source = 'dbusmenu';
                    base.sourceLabel = 'Exported DBusMenu';
                    base.menus = dbusRes.menus;
                    base.dbusTarget = {service: dbusRes.service, path: dbusRes.path};
                    return base;
                }
            }
        }

        // 3. Clearly labeled built-in shortcut profile (Chrome, T3 Code, Codex, VS Code, Firefox, etc.)
        if (cfg.shortcutProfiles) {
            const prof = findShortcutProfile([
                win.get_wm_class(),
                win.get_wm_class_instance(),
                win.get_gtk_application_id(),
                win.get_sandboxed_app_id(),
            ]);
            if (prof) {
                base.source = 'shortcut-profile';
                base.sourceLabel = `Shortcut profile · ${prof.label}`;
                base.appItems = prof.appItems ?? [];
                base.menus = prof.menus.map(m => ({title: m.title, items: m.items, isShortcutSection: true}));
                return base;
            }
        }

        return base;
    }

    _clearButtons() {
        this._closeOpenMenu();
        for (const view of this._views)
            this._clearView(view);
    }

    _clearView(view) {
        if (this._openMenu && view.entries.some(e => e.menu === this._openMenu))
            this._closeOpenMenu();
        for (const {menu} of view.entries) {
            view.menuManager.removeMenu(menu);
            menu.destroy();
        }
        view.entries = [];
        view.signature = null;
        view.container.destroy_all_children();
        view.panel?.setMenuOpen(false);
    }

    _closeOpenMenu() {
        if (this._openMenu) {
            const m = this._openMenu;
            this._openMenu = null;
            m.close(NO_ANIMATION);
        }
    }

    _measureAvailableWidth() {
        const leftBox = Main.panel._leftBox;
        const centerBox = Main.panel._centerBox;
        if (!leftBox || !centerBox)
            return 0;

        const [leftX] = leftBox.get_transformed_position();
        const [centerX] = centerBox.get_transformed_position();
        if (!Number.isFinite(leftX) || !Number.isFinite(centerX) || centerX <= leftX)
            return 0;

        let othersW = 0;
        for (const child of leftBox.get_children()) {
            if (child === this._container || !child.visible)
                continue;
            const [, natW] = child.get_preferred_width(-1);
            othersW += Math.max(0, natW);
        }
        return Math.max(0, Math.floor(centerX - (leftX + othersW) - GAP_SAFETY_PX));
    }

    _scheduleLayout() {
        if (this._destroyed || this._layoutIdleId)
            return;
        this._layoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdleId = 0;
            this._rebuildBar();
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildTopLevelSpecs(model, cfg) {
        const specs = [
            {
                title: model.appName,
                isAppMenu: true,
                populate: menu => this._populateAppMenu(menu, model),
            },
        ];

        for (const section of model.menus) {
            specs.push({
                title: section.title,
                isAppMenu: false,
                populate: menu => this._populateSectionMenu(menu, model, section),
            });
        }

        if (cfg.showWindowMenu) {
            specs.push({
                title: 'Window',
                isAppMenu: false,
                populate: menu => this._populateWindowMenu(menu, model),
            });
        }

        return specs;
    }

    _estimateButtonWidth(title, isAppMenu) {
        // Fast, deterministic width estimate matching GNOME Shell's panel font
        // (~7.8px/char + 18px horizontal padding + 4px margin) so layout decisions
        // never trigger recursive allocation loops.
        const charPx = isAppMenu ? 8.4 : 7.8;
        return Math.ceil(Math.min(26, title.length) * charPx) + 22;
    }

    _rebuildBar() {
        if (this._destroyed)
            return;

        if (!this._shouldShowPanel()) {
            this._clearButtons();
            this._hideAllMenus();
            return;
        }

        const cfg = this._getConfig();
        const model = this._activeModel;
        const specs = this._buildTopLevelSpecs(model, cfg);
        for (const view of this._views)
            this._rebuildView(view, model, specs, cfg);
    }

    _rebuildView(view, model, specs, cfg) {
        const available = view.measure();

        // If GNOME's panel hasn't allocated centerBox yet, wait for its allocation signal.
        if (view.isPrimary && available === 0 &&
            Main.panel._centerBox?.get_transformed_position?.()[0] === 0) {
            this._clearView(view);
            view.container.visible = false;
            return;
        }

        const widths = specs.map(s => this._estimateButtonWidth(s.title, s.isAppMenu));
        const compactLabel = `${model.appName.slice(0, 20)} ▾`;
        const compactW = Math.max(COMPACT_FALLBACK_PX, this._estimateButtonWidth(compactLabel, true));
        const plan = planPanelBarLayout({
            itemWidths: widths,
            availableWidth: available,
            compactWidth: compactW,
            overflowButtonWidth: OVERFLOW_BTN_PX,
            forceCompact: cfg.compactOnly,
        });

        // Panel reallocations (the clock text changing width, an indicator
        // appearing) land here often. Rebuilding only when the result changes
        // keeps an open menu open.
        const signature = [
            this._modelGen, plan.mode, plan.visibleCount, plan.overflowCount,
            compactLabel, ...specs.map(s => s.title),
        ].join('\u0001');
        if (signature === view.signature) {
            view.container.visible = plan.mode !== 'hidden';
            return;
        }
        this._clearView(view);
        view.signature = signature;

        if (plan.mode === 'hidden') {
            view.container.visible = false;
            return;
        }

        view.container.visible = true;

        if (plan.mode === 'compact') {
            this._addMenuButton(view, compactLabel, true, menu => {
                this._populateAppMenu(menu, model);
                if (specs.length > 1)
                    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                for (let i = 1; i < specs.length; i++) {
                    const sub = new PopupMenu.PopupSubMenuMenuItem(specs[i].title);
                    specs[i].populate(sub.menu);
                    menu.addMenuItem(sub);
                }
            });
            return;
        }

        const count = plan.visibleCount;
        for (let i = 0; i < count; i++)
            this._addMenuButton(view, specs[i].title, specs[i].isAppMenu, specs[i].populate);

        if (plan.mode === 'overflow' && plan.overflowCount > 0) {
            this._addMenuButton(view, '⋯', false, menu => {
                for (let i = count; i < specs.length; i++) {
                    const sub = new PopupMenu.PopupSubMenuMenuItem(specs[i].title);
                    specs[i].populate(sub.menu);
                    menu.addMenuItem(sub);
                }
            });
        }
    }

    _addMenuButton(view, labelText, isAppMenu, populateFn) {
        const display = labelText.length > 26 ? `${labelText.slice(0, 25)}…` : labelText;
        const label = new St.Label({
            text: display,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: isAppMenu ? 'tlc-pro-menubar-app' : '',
        });
        const btn = new St.Button({
            style_class: 'panel-button tlc-pro-menubar-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: label,
        });

        const menu = new PopupMenu.PopupMenu(btn, 0.0, St.Side.TOP);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        view.menuManager.addMenu(menu);

        const openThisMenu = () => {
            // A menu must be anchored to a mapped, allocated button. A live
            // model update can replace the button during a pointer crossing.
            if (!btn.mapped || !btn.has_allocation() || btn.width <= 0 || btn.height <= 0)
                return;
            if (this._openMenu && this._openMenu !== menu)
                this._openMenu.close(NO_ANIMATION);
            menu.removeAll();
            populateFn(menu);
            menu.open(NO_ANIMATION);
        };

        btn.connect('clicked', () => {
            if (menu.isOpen)
                menu.close(NO_ANIMATION);
            else
                openThisMenu();
        });

        // macOS-style hover-scrubbing while any menu in the bar is open.
        btn.connect('notify::hover', () => {
            if (btn.hover && this._openMenu && this._openMenu !== menu)
                openThisMenu();
        });

        menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen) {
                this._openMenu = menu;
                btn.add_style_class_name('tlc-pro-menubar-open');
            } else {
                if (this._openMenu === menu)
                    this._openMenu = null;
                btn.remove_style_class_name('tlc-pro-menubar-open');
            }
            view.panel?.setMenuOpen(isOpen);
        });

        view.container.add_child(btn);
        view.entries.push({btn, menu});
    }

    _appendMenuItems(menu, model, items) {
        let added = 0;
        for (const item of items ?? []) {
            if (item.kind === 'separator') {
                if (added > 0)
                    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                continue;
            }
            if (item.kind === 'submenu' && item.items?.length > 0) {
                const sub = new PopupMenu.PopupSubMenuMenuItem(item.label);
                sub.setSensitive(item.enabled !== false);
                this._appendMenuItems(sub.menu, model, item.items);
                menu.addMenuItem(sub);
                added++;
                continue;
            }
            if (!item.label)
                continue;

            const row = new PopupMenu.PopupMenuItem(item.label);
            row.setSensitive(item.enabled !== false);
            if (item.checked === true)
                row.setOrnament(PopupMenu.Ornament.CHECK);
            else if (item.checked === false)
                row.setOrnament(PopupMenu.Ornament.NONE);

            if (item.accel) {
                row.add_child(new St.Label({
                    text: item.accel,
                    style_class: 'tlc-pro-menu-accel',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            row.connect('activate', () => this._invokeItem(model, item));
            menu.addMenuItem(row);
            added++;
        }
    }

    _invokeItem(model, item) {
        if (!model?.win || model !== this._activeModel || Main.sessionMode.isLocked)
            return;
        if (item.kind === 'gtk-action' && model.gtkTarget) {
            const path = item.prefix === 'win' ? model.gtkTarget.winPath : model.gtkTarget.appPath;
            activateGtkAction(model.gtkTarget.busName, path, item.actionName, item.targetVariant ?? null);
        } else if (item.kind === 'dbusmenu' && model.dbusTarget) {
            activateCanonicalDbusMenuItem(model.dbusTarget.service, model.dbusTarget.path, item.id);
        } else if (item.kind === 'shortcut') {
            this._shortcuts.sendToWindow(model.win, item.keys);
        }
    }

    _populateAppMenu(menu, model) {
        const win = model.win;
        const app = model.app;

        if (model.appItems?.length > 0) {
            const nonQuit = model.appItems.filter(i => i.actionName !== 'quit');
            if (nonQuit.length > 0) {
                this._appendMenuItems(menu, model, nonQuit);
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            }
        }

        if (app?.can_open_new_window?.()) {
            menu.addAction('New Window', () => app.open_new_window(-1));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        if (win.can_minimize())
            menu.addAction(`Hide ${model.appName}`, () => win.minimize());

        menu.addAction('Hide Others', () => {
            const ws = global.workspace_manager.get_active_workspace();
            for (const other of ws.list_windows()) {
                if (other !== win && isTrackableWindow(other) && other.can_minimize() && !other.minimized)
                    other.minimize();
            }
        });
        menu.addAction('Show All', () => {
            const ws = global.workspace_manager.get_active_workspace();
            for (const other of ws.list_windows()) {
                if (isTrackableWindow(other) && other.minimized)
                    other.unminimize();
            }
        });

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const quitAction = model.appItems?.find(i => i.kind === 'gtk-action' && i.actionName === 'quit');
        menu.addAction(`Quit ${model.appName}`, () => {
            if (quitAction && model.gtkTarget) {
                activateGtkAction(model.gtkTarget.busName, model.gtkTarget.appPath, 'quit', null);
                return;
            }
            const ts = global.get_current_time();
            const wins = app?.get_windows?.() ?? [win];
            for (const w of wins) {
                if (w.can_close())
                    w.delete(ts);
            }
        });

        if (model.sourceLabel) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const badge = new PopupMenu.PopupMenuItem(model.sourceLabel, {reactive: false});
            badge.label.add_style_class_name('tlc-pro-menu-source');
            menu.addMenuItem(badge);
        }
    }

    _populateSectionMenu(menu, model, section) {
        this._appendMenuItems(menu, model, section.items);
        if (section.isShortcutSection) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const badge = new PopupMenu.PopupMenuItem('Shortcut profile (local app menus remain active)', {
                reactive: false,
            });
            badge.label.add_style_class_name('tlc-pro-menu-source');
            menu.addMenuItem(badge);
        }
    }

    _populateWindowMenu(menu, model) {
        const win = model.win;
        if (win.can_minimize())
            menu.addAction('Minimize', () => win.minimize());
        if (win.can_maximize()) {
            menu.addAction(win.is_maximized() ? 'Restore' : 'Maximize', () => {
                if (win.is_maximized())
                    win.unmaximize();
                else
                    win.maximize();
                win.activate(global.get_current_time());
            });
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction('Tile Left Half', () => tileWindowHalf(win, 'left'));
            menu.addAction('Tile Right Half', () => tileWindowHalf(win, 'right'));
        }
        menu.addAction(win.is_fullscreen() ? 'Exit Fullscreen' : 'Enter Fullscreen', () => {
            if (win.is_fullscreen())
                win.unmake_fullscreen();
            else
                win.make_fullscreen();
        });

        const above = new PopupMenu.PopupSwitchMenuItem('Always on Top', win.is_above());
        above.connect('toggled', (_item, state) => {
            if (state)
                win.make_above();
            else
                win.unmake_above();
        });
        menu.addMenuItem(above);

        if (win.can_close()) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction('Close Window', () => win.delete(global.get_current_time()));
        }

        // Open windows list for this application
        const appWindows = (model.app?.get_windows?.() ?? []).filter(isTrackableWindow);
        if (appWindows.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            for (const w of appWindows) {
                const title = (w.get_title() || model.appName).slice(0, 44);
                const item = new PopupMenu.PopupMenuItem(title);
                if (w === win)
                    item.setOrnament(PopupMenu.Ornament.CHECK);
                item.connect('activate', () => w.activate(global.get_current_time()));
                menu.addMenuItem(item);
            }
        }
    }
}
