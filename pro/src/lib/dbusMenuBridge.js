// SPDX-License-Identifier: GPL-2.0-or-later
//
// Bridges real exported menus and actions into the top-panel AppMenuBar:
//   1. org.gtk.Menus (Gio.DBusMenuModel + org.gtk.Actions)
//   2. com.canonical.AppMenu.Registrar + com.canonical.dbusmenu (Qt/Electron/GTK3)
//   3. org.gtk.Actions (app.* / win.* live GActions for GTK4/libadwaita apps)
//   4. Native Clutter VirtualInputDevice keyboard dispatcher for clearly labeled
//      built-in shortcut profiles when an app exports no menu over D-Bus.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {buildMenusFromGtkActions, stripMnemonic} from './menuProfiles.js';

const REGISTRAR_BUS = 'com.canonical.AppMenu.Registrar';
const REGISTRAR_PATH = '/com/canonical/AppMenu/Registrar';
const REGISTRAR_XML = `
<node>
  <interface name="com.canonical.AppMenu.Registrar">
    <method name="RegisterWindow">
      <arg name="windowId" type="u" direction="in"/>
      <arg name="menuObjectPath" type="o" direction="in"/>
    </method>
    <method name="UnregisterWindow">
      <arg name="windowId" type="u" direction="in"/>
    </method>
    <method name="GetMenuForWindow">
      <arg name="windowId" type="u" direction="in"/>
      <arg name="service" type="s" direction="out"/>
      <arg name="menuObjectPath" type="o" direction="out"/>
    </method>
    <method name="GetMenus">
      <arg name="menus" type="a(uso)" direction="out"/>
    </method>
  </interface>
</node>`;

const DBUS_TIMEOUT_MS = 1200;
const MAX_MENU_DEPTH = 4;
const MAX_MENU_ITEMS = 80;

function dbusCall(busName, objectPath, iface, method, params = null, replyType = null, cancellable = null) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(
            busName,
            objectPath,
            iface,
            method,
            params,
            replyType,
            Gio.DBusCallFlags.NO_AUTO_START,
            DBUS_TIMEOUT_MS,
            cancellable,
            (conn, res) => {
                try {
                    resolve(conn.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

/**
 * Lightweight com.canonical.AppMenu.Registrar implementation.
 * Claims the name only if unclaimed, cleans up entries when senders vanish,
 * and releases everything on destroy().
 */
export class CanonicalRegistrar {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._entries = new Map(); // windowId -> {service, path, pid}
        this._ownerId = 0;
        this._exported = null;
        this._nameSubId = 0;
        this._enabled = false;
    }

    start() {
        if (this._enabled)
            return;
        this._enabled = true;
        this._requests = new Gio.Cancellable();
        try {
            this._exported = Gio.DBusExportedObject.wrapJSObject(REGISTRAR_XML, this);
            this._exported.export(Gio.DBus.session, REGISTRAR_PATH);
        } catch {
            this._exported = null;
            this._enabled = false;
            return;
        }

        this._ownerId = Gio.bus_own_name(
            Gio.BusType.SESSION,
            REGISTRAR_BUS,
            Gio.BusNameOwnerFlags.NONE,
            null,
            null,
            null);

        this._nameSubId = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _sig, params) => {
                const [name, , newOwner] = params.deepUnpack();
                if (newOwner !== '')
                    return;
                let removed = false;
                for (const [wid, entry] of [...this._entries.entries()]) {
                    if (entry.service === name) {
                        this._entries.delete(wid);
                        removed = true;
                    }
                }
                if (removed)
                    this._onChanged?.();
            });
    }

    stop() {
        if (!this._enabled)
            return;
        this._enabled = false;
        if (this._nameSubId) {
            Gio.DBus.session.signal_unsubscribe(this._nameSubId);
            this._nameSubId = 0;
        }
        if (this._ownerId) {
            Gio.bus_unown_name(this._ownerId);
            this._ownerId = 0;
        }
        if (this._exported) {
            try {
                this._exported.unexport();
            } catch {
                // Ignore if already unexported
            }
            this._exported = null;
        }
        this._requests.cancel();
        this._entries.clear();
    }

    // D-Bus method implementations
    RegisterWindowAsync([windowId, menuObjectPath], invocation) {
        const sender = invocation.get_sender();
        const entry = {service: sender, path: menuObjectPath, pid: 0};
        this._entries.set(windowId, entry);
        invocation.return_value(null);

        dbusCall(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'GetConnectionUnixProcessID',
            new GLib.Variant('(s)', [sender]),
            new GLib.VariantType('(u)'), this._requests
        ).then(res => {
            const [pid] = res.deepUnpack();
            if (this._entries.get(windowId) === entry) {
                entry.pid = pid;
                this._onChanged?.();
            }
        }).catch(() => {});
        this._onChanged?.();
    }

    UnregisterWindow(windowId) {
        if (this._entries.delete(windowId))
            this._onChanged?.();
    }

    GetMenuForWindow(windowId) {
        const entry = this._entries.get(windowId);
        return entry ? [entry.service, entry.path] : ['', '/'];
    }

    GetMenus() {
        return [...this._entries.entries()].map(([wid, e]) => [wid, e.service, e.path]);
    }

    findForWindow(metaWindow) {
        if (!this._enabled || this._entries.size === 0 || !metaWindow)
            return null;
        // Try matching X11 XID if present in window description (0x... on XWayland)
        const desc = metaWindow.get_description?.() ?? '';
        const xidMatch = desc.match(/^0x([0-9a-fA-F]+)/);
        if (xidMatch) {
            const xid = parseInt(xidMatch[1], 16);
            if (this._entries.has(xid))
                return this._entries.get(xid);
        }
        // Fallback: match by Unix PID of the D-Bus sender
        const pid = metaWindow.get_pid?.() ?? 0;
        if (pid > 0) {
            const matches = [...this._entries.values()].filter(entry => entry.pid === pid);
            return matches.length === 1 ? matches[0] : null;
        }
        return null;
    }
}

function parseDbusMenuNode(node, depth = 0, counter = {n: 0}) {
    if (!node || depth > MAX_MENU_DEPTH || counter.n >= MAX_MENU_ITEMS)
        return null;
    counter.n++;
    const [id, props, children] = node;
    const visible = props.visible !== undefined ? Boolean(props.visible.unpack()) : true;
    if (!visible)
        return null;
    const type = props.type ? props.type.unpack() : 'standard';
    if (type === 'separator')
        return {kind: 'separator'};

    const label = stripMnemonic(props.label ? props.label.unpack() : '');
    const enabled = props.enabled !== undefined ? Boolean(props.enabled.unpack()) : true;
    const toggleType = props['toggle-type'] ? props['toggle-type'].unpack() : '';
    const toggleState = props['toggle-state'] ? props['toggle-state'].unpack() : -1;
    const checked = (toggleType === 'checkmark' || toggleType === 'radio')
        ? toggleState === 1
        : null;

    let accel = '';
    if (props.shortcut) {
        const sc = props.shortcut.deepUnpack();
        if (Array.isArray(sc) && Array.isArray(sc[0]))
            accel = sc[0].join('+');
    }

    const subItems = [];
    if (Array.isArray(children)) {
        for (const childVariant of children) {
            if (counter.n >= MAX_MENU_ITEMS)
                break;
            const parsed = parseDbusMenuNode(childVariant.deepUnpack(), depth + 1, counter);
            if (parsed)
                subItems.push(parsed);
        }
    }

    if (subItems.length > 0) {
        return {
            kind: 'submenu',
            id,
            label,
            enabled,
            items: subItems,
        };
    }

    if (!label)
        return null;

    return {
        kind: 'dbusmenu',
        id,
        label,
        enabled,
        checked,
        accel,
    };
}

/**
 * Fetches top-level menus from a com.canonical.dbusmenu exporter.
 *
 * @param {{service: string, path: string}} target
 * @returns {Promise<{service: string, path: string, menus: object[]}|null>}
 */
export async function fetchCanonicalDbusMenu(target, session) {
    if (!target?.service || !target?.path)
        return null;
    try {
        for (const signal of ['LayoutUpdated', 'ItemsPropertiesUpdated'])
            session.watch(target.service, target.path, 'com.canonical.dbusmenu', signal);
        const propNames = ['label', 'enabled', 'visible', 'type', 'toggle-type', 'toggle-state', 'shortcut', 'children-display'];
        const res = await dbusCall(
            target.service,
            target.path,
            'com.canonical.dbusmenu',
            'GetLayout',
            new GLib.Variant('(iias)', [0, MAX_MENU_DEPTH, propNames]),
            new GLib.VariantType('(u(ia{sv}av))'), session.cancellable);
        const [, root] = res.deepUnpack();
        const [, , topChildren] = root;
        const menus = [];
        const counter = {n: 0};
        for (const childV of topChildren ?? []) {
            if (counter.n >= MAX_MENU_ITEMS)
                break;
            const parsed = parseDbusMenuNode(childV.deepUnpack(), 0, counter);
            if (parsed && parsed.label && parsed.items?.length > 0)
                menus.push({title: parsed.label, id: parsed.id, items: parsed.items});
        }
        return menus.length > 0 ? {service: target.service, path: target.path, menus} : null;
    } catch {
        return null;
    }
}

export function activateCanonicalDbusMenuItem(service, path, id) {
    dbusCall(
        service,
        path,
        'com.canonical.dbusmenu',
        'Event',
        new GLib.Variant('(isvu)', [id, 'clicked', new GLib.Variant('i', 0), Math.floor(Date.now() / 1000)])
    ).catch(() => {});
}

async function describeGtkActions(busName, objectPath, prefix, session) {
    if (!busName || !objectPath)
        return [];
    try {
        session.watch(busName, objectPath, 'org.gtk.Actions', 'Changed');
        const res = await dbusCall(
            busName,
            objectPath,
            'org.gtk.Actions',
            'DescribeAll',
            null,
            new GLib.VariantType('(a{s(bgav)})'), session.cancellable);
        const [map] = res.deepUnpack();
        const out = [];
        for (const [name, tuple] of Object.entries(map ?? {})) {
            const [enabled, paramType, states] = tuple;
            let boolState = null;
            if (Array.isArray(states) && states.length > 0) {
                const raw = states[0]?.unpack?.();
                if (typeof raw === 'boolean')
                    boolState = raw;
            }
            out.push({
                prefix,
                name,
                enabled: Boolean(enabled),
                paramType: paramType ?? '',
                state: boolState,
            });
        }
        return out;
    } catch {
        return [];
    }
}

function readGioMenuModel(model, actionsByName, depth = 0, counter = {n: 0}) {
    if (!model || depth > MAX_MENU_DEPTH || counter.n >= MAX_MENU_ITEMS)
        return [];
    const items = [];
    const n = model.get_n_items();
    for (let i = 0; i < n && counter.n < MAX_MENU_ITEMS; i++) {
        counter.n++;
        const section = model.get_item_link(i, Gio.MENU_LINK_SECTION);
        if (section) {
            const secItems = readGioMenuModel(section, actionsByName, depth + 1, counter);
            if (secItems.length > 0) {
                if (items.length > 0 && items[items.length - 1].kind !== 'separator')
                    items.push({kind: 'separator'});
                items.push(...secItems);
            }
            continue;
        }

        const labelV = model.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_LABEL, null);
        const label = stripMnemonic(labelV ? labelV.unpack() : '');
        const submenu = model.get_item_link(i, Gio.MENU_LINK_SUBMENU);
        if (submenu) {
            const subItems = readGioMenuModel(submenu, actionsByName, depth + 1, counter);
            if (label && subItems.length > 0)
                items.push({kind: 'submenu', label, enabled: true, items: subItems});
            continue;
        }

        const actionV = model.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_ACTION, null);
        const fullAction = actionV ? actionV.unpack() : '';
        if (!label || !fullAction)
            continue;

        const dot = fullAction.indexOf('.');
        const prefix = dot > 0 ? fullAction.slice(0, dot) : 'app';
        const actionName = dot > 0 ? fullAction.slice(dot + 1) : fullAction;
        const desc = actionsByName.get(`${prefix}.${actionName}`);
        const targetV = model.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_TARGET, null);

        items.push({
            kind: 'gtk-action',
            label,
            prefix,
            actionName,
            targetVariant: targetV ?? null,
            enabled: desc ? desc.enabled : true,
            checked: desc ? desc.state : null,
        });
    }
    return items;
}

// One subscription lifetime per focused window and refresh. Keep models live
// after the initial read, and settle every pending wait on cancellation.
export class MenuSession {
    constructor(onChanged) {
        this.cancellable = new Gio.Cancellable();
        this._onChanged = onChanged;
        this._models = new Map();
        this._subscriptions = [];
        this._pending = new Set();
        this._remaining = MAX_MENU_ITEMS;
        this._deadline = 0;
        this._timer = 0;
        this.closed = false;
    }

    watch(bus, path, iface, signal) {
        if (this.closed)
            return;
        const id = Gio.DBus.session.signal_subscribe(bus, iface, signal, path, null,
            Gio.DBusSignalFlags.NONE, () => this._changed());
        this._subscriptions.push(id);
    }

    _changed() {
        if (!this.closed)
            this._onChanged();
    }

    _settle() {
        for (const finish of this._pending)
            finish();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.cancellable.cancel();
        this._settle();
        for (const [model, id] of this._models)
            model.disconnect(id);
        this._models.clear();
        for (const id of this._subscriptions)
            Gio.DBus.session.signal_unsubscribe(id);
        this._subscriptions.length = 0;
    }

    async load(model, depth = 0) {
        if (!model || this.closed || depth > MAX_MENU_DEPTH || this._models.has(model) ||
            this._models.size >= MAX_MENU_ITEMS || this._remaining <= 0)
            return;
        if (!this._deadline)
            this._deadline = GLib.get_monotonic_time() + 500000;
        await new Promise(resolve => {
            const finish = () => {
                this._pending.delete(finish);
                resolve();
            };
            this._pending.add(finish);
            this._models.set(model, model.connect('items-changed', () => {
                if (this._pending.has(finish))
                    finish();
                else
                    this._changed();
            }));
            const ms = Math.ceil((this._deadline - GLib.get_monotonic_time()) / 1000);
            if (model.get_n_items() || ms <= 0) {
                finish();
            } else if (!this._timer) {
                this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                    this._timer = 0;
                    this._settle();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        if (this.closed)
            return;
        const children = [];
        for (let i = 0; i < model.get_n_items() && this._remaining > 0; i++) {
            this._remaining--;
            for (const link of [Gio.MENU_LINK_SECTION, Gio.MENU_LINK_SUBMENU]) {
                const child = model.get_item_link(i, link);
                if (child)
                    children.push(this.load(child, depth + 1));
            }
        }
        await Promise.all(children);
        if (!depth && !this.closed)
            this._settle();
    }
}

/**
 * Inspects a GTK / GApplication Meta.Window for real exported org.gtk.Menus
 * (menubar / appmenu) or real exported org.gtk.Actions (app.* / win.*).
 *
 * @param {object} metaWindow Meta.Window
 * @param {{includeGtkActions: boolean, session: MenuSession}} opts
 * @returns {Promise<{source: 'gtk-menubar'|'gtk-actions', busName: string, appPath: string, winPath: string, appItems: object[], menus: object[]}|null>}
 */
export async function fetchGtkWindowMenus(metaWindow, {includeGtkActions = true, session}) {
    const busName = metaWindow.get_gtk_unique_bus_name?.();
    if (!busName)
        return null;

    const appPath = metaWindow.get_gtk_application_object_path?.() ?? '';
    const winPath = metaWindow.get_gtk_window_object_path?.() ?? '';
    const menubarPath = metaWindow.get_gtk_menubar_object_path?.() ?? '';
    const appMenuPath = metaWindow.get_gtk_app_menu_object_path?.() ?? '';

    const [appActions, winActions] = await Promise.all([
        describeGtkActions(busName, appPath, 'app', session),
        describeGtkActions(busName, winPath, 'win', session),
    ]);
    if (session.closed)
        return null;
    const allActions = [...appActions, ...winActions];
    const byName = new Map(allActions.map(a => [`${a.prefix}.${a.name}`, a]));

    // 1. Real exported GMenuModel menubar / appmenu
    if (menubarPath || appMenuPath) {
        try {
            const menus = [];
            let appItems = [];
            if (appMenuPath) {
                const appModel = Gio.DBusMenuModel.get(Gio.DBus.session, busName, appMenuPath);
                await session.load(appModel);
                if (session.closed)
                    return null;
                appItems = readGioMenuModel(appModel, byName);
            }
            if (menubarPath) {
                const barModel = Gio.DBusMenuModel.get(Gio.DBus.session, busName, menubarPath);
                await session.load(barModel);
                if (session.closed)
                    return null;
                const top = readGioMenuModel(barModel, byName);
                for (const entry of top) {
                    if (entry.kind === 'submenu' && entry.items?.length > 0)
                        menus.push({title: entry.label, items: entry.items});
                }
            }
            if (menus.length > 0 || appItems.length > 0) {
                return {
                    source: 'gtk-menubar',
                    busName,
                    appPath,
                    winPath,
                    appItems,
                    menus,
                };
            }
        } catch {
            // Fall through to org.gtk.Actions
        }
    }

    // 2. Modern GTK 4 / libadwaita exported GActions (no legacy menubar)
    if (includeGtkActions && allActions.length > 0) {
        const categorized = buildMenusFromGtkActions(allActions);
        if (categorized.appItems.length > 0 || categorized.menus.length > 0) {
            return {
                source: 'gtk-actions',
                busName,
                appPath,
                winPath,
                appItems: categorized.appItems,
                menus: categorized.menus,
            };
        }
    }

    return null;
}

export function activateGtkAction(busName, objectPath, actionName, targetVariant = null) {
    if (!busName || !objectPath || !actionName)
        return;
    const params = targetVariant ? [targetVariant] : [];
    dbusCall(
        busName,
        objectPath,
        'org.gtk.Actions',
        'Activate',
        new GLib.Variant('(sava{sv})', [actionName, params, {}])
    ).catch(() => {});
}

/**
 * Dispatches keyboard shortcuts natively on Wayland / XWayland via
 * Clutter's built-in VirtualInputDevice keyboard (zero external binaries).
 */
export class ShortcutDispatcher {
    constructor(canDispatch) {
        this._canDispatch = canDispatch;
        this._keyboard = null;
        this._pendingTimers = new Set();
    }

    _ensureKeyboard() {
        if (!this._keyboard) {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        return this._keyboard;
    }

    sendToWindow(metaWindow, keyNames = []) {
        if (!metaWindow || !Array.isArray(keyNames) || keyNames.length === 0)
            return;
        const keyvals = keyNames.map(name => Clutter[`KEY_${name}`]);
        if (!this._canDispatch(metaWindow) ||
            keyvals.some(kv => !Number.isInteger(kv) || kv <= 0 || kv === Clutter.KEY_VoidSymbol))
            return;

        // Let the seat announce a newly created device and the Shell release
        // its menu grab before checking focus again. Never replay a chord.
        let kb;
        try {
            kb = this._ensureKeyboard();
        } catch (e) {
            console.warn('Traffic lights: keyboard input unavailable', e);
            return;
        }
        const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._pendingTimers.delete(tid);
            if (!this._canDispatch(metaWindow) || global.stage.get_key_focus())
                return GLib.SOURCE_REMOVE;
            try {
                const nowUs = GLib.get_monotonic_time();
                const pressed = [];
                try {
                    for (const kv of keyvals) {
                        kb.notify_keyval(nowUs, kv, Clutter.KeyState.PRESSED);
                        pressed.push(kv);
                    }
                } finally {
                    for (const kv of pressed.reverse())
                        kb.notify_keyval(GLib.get_monotonic_time(), kv, Clutter.KeyState.RELEASED);
                }
            } catch (e) {
                console.warn('Traffic lights: keyboard input unavailable', e);
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(tid);
    }

    cancel() {
        for (const tid of this._pendingTimers)
            GLib.source_remove(tid);
        this._pendingTimers.clear();
    }

    destroy() {
        this.cancel();
        this._keyboard = null;
    }
}
