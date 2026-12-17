// SPDX-License-Identifier: GPL-2.0-or-later
//
// Bridges real exported menus and actions into the top-panel AppMenuBar:
//   1. org.gtk.Menus (Gio.DBusMenuModel + org.gtk.Actions)
//   2. com.canonical.AppMenu.Registrar + com.canonical.dbusmenu (Qt/Electron/GTK3)
//   3. org.gtk.Actions (app.* / win.* live GActions for GTK4/libadwaita apps)
//   4. Native Clutter VirtualInputDevice keyboard dispatcher for clearly labeled
//      verified shortcut profiles when an app exports no menu over D-Bus.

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

function dbusCall(busName, objectPath, iface, method, params = null, replyType = null) {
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
            null,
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
            new GLib.VariantType('(u)')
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
            for (const entry of this._entries.values()) {
                if (entry.pid === pid)
                    return entry;
            }
        }
        return null;
    }
}

function parseDbusMenuNode(node, depth = 0, counter = {n: 0}) {
    if (!node || depth > MAX_MENU_DEPTH || counter.n > MAX_MENU_ITEMS)
        return null;
    const [id, props, children] = node;
    const visible = props.visible !== undefined ? Boolean(props.visible.unpack()) : true;
    if (!visible)
        return null;
    const type = props.type ? props.type.unpack() : 'standard';
    if (type === 'separator')
        return {kind: 'separator'};

    counter.n++;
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
export async function fetchCanonicalDbusMenu(target) {
    if (!target?.service || !target?.path)
        return null;
    try {
        const propNames = ['label', 'enabled', 'visible', 'type', 'toggle-type', 'toggle-state', 'shortcut', 'children-display'];
        const res = await dbusCall(
            target.service,
            target.path,
            'com.canonical.dbusmenu',
            'GetLayout',
            new GLib.Variant('(iias)', [0, MAX_MENU_DEPTH, propNames]),
            new GLib.VariantType('(u(ia{sv}av))'));
        const [, root] = res.deepUnpack();
        const [, , topChildren] = root;
        const menus = [];
        for (const childV of topChildren ?? []) {
            const parsed = parseDbusMenuNode(childV.deepUnpack(), 0, {n: 0});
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

async function describeGtkActions(busName, objectPath, prefix) {
    if (!busName || !objectPath)
        return [];
    try {
        const res = await dbusCall(
            busName,
            objectPath,
            'org.gtk.Actions',
            'DescribeAll',
            null,
            new GLib.VariantType('(a{s(bgav)})'));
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
    if (!model || depth > MAX_MENU_DEPTH || counter.n > MAX_MENU_ITEMS)
        return [];
    const items = [];
    const n = model.get_n_items();
    for (let i = 0; i < n && counter.n <= MAX_MENU_ITEMS; i++) {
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
            counter.n++;
            const subItems = readGioMenuModel(submenu, actionsByName, depth + 1, counter);
            if (label && subItems.length > 0)
                items.push({kind: 'submenu', label, enabled: true, items: subItems});
            continue;
        }

        const actionV = model.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_ACTION, null);
        const fullAction = actionV ? actionV.unpack() : '';
        if (!label || !fullAction)
            continue;
        counter.n++;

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

/**
 * A Gio.DBusMenuModel has no items until something subscribes to it: it asks
 * the app for its contents only once a handler is connected, and every
 * submenu and section is a separate model that loads on its own. Subscribes
 * to the whole tree and waits for each part, up to `timeoutMs` per level.
 * The handlers are pushed onto `handles`; disconnect them once read.
 *
 * @param {object} model Gio.MenuModel
 * @param {Array} handles receives [model, handlerId] pairs
 * @param {number} timeoutMs
 * @param {number} depth
 * @returns {Promise<void>}
 */
export async function loadMenuModel(model, handles, timeoutMs = 500, depth = 0) {
    if (!model || depth > MAX_MENU_DEPTH)
        return;
    await new Promise(resolve => {
        let timer = 0;
        const finish = () => {
            if (timer) {
                GLib.source_remove(timer);
                timer = 0;
            }
            resolve();
        };
        handles.push([model, model.connect('items-changed', finish)]);
        if (model.get_n_items() > 0) {
            finish();
            return;
        }
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            timer = 0;
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
    const children = [];
    for (let i = 0; i < model.get_n_items(); i++) {
        for (const link of [Gio.MENU_LINK_SECTION, Gio.MENU_LINK_SUBMENU]) {
            const child = model.get_item_link(i, link);
            if (child)
                children.push(loadMenuModel(child, handles, timeoutMs, depth + 1));
        }
    }
    await Promise.all(children);
}

/**
 * Inspects a GTK / GApplication Meta.Window for real exported org.gtk.Menus
 * (menubar / appmenu) or real exported org.gtk.Actions (app.* / win.*).
 *
 * @param {object} metaWindow Meta.Window
 * @param {{includeGtkActions: boolean}} opts
 * @returns {Promise<{source: 'gtk-menubar'|'gtk-actions', busName: string, appPath: string, winPath: string, appItems: object[], menus: object[]}|null>}
 */
export async function fetchGtkWindowMenus(metaWindow, {includeGtkActions = true} = {}) {
    const busName = metaWindow.get_gtk_unique_bus_name?.();
    if (!busName)
        return null;

    const appPath = metaWindow.get_gtk_application_object_path?.() ?? '';
    const winPath = metaWindow.get_gtk_window_object_path?.() ?? '';
    const menubarPath = metaWindow.get_gtk_menubar_object_path?.() ?? '';
    const appMenuPath = metaWindow.get_gtk_app_menu_object_path?.() ?? '';

    const [appActions, winActions] = await Promise.all([
        describeGtkActions(busName, appPath, 'app'),
        describeGtkActions(busName, winPath, 'win'),
    ]);
    const allActions = [...appActions, ...winActions];
    const byName = new Map(allActions.map(a => [`${a.prefix}.${a.name}`, a]));

    // 1. Real exported GMenuModel menubar / appmenu
    if (menubarPath || appMenuPath) {
        // Keep the models subscribed until they are read.
        const handles = [];
        try {
            const menus = [];
            let appItems = [];
            if (appMenuPath) {
                const appModel = Gio.DBusMenuModel.get(Gio.DBus.session, busName, appMenuPath);
                await loadMenuModel(appModel, handles);
                appItems = readGioMenuModel(appModel, byName);
            }
            if (menubarPath) {
                const barModel = Gio.DBusMenuModel.get(Gio.DBus.session, busName, menubarPath);
                await loadMenuModel(barModel, handles);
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
        } finally {
            for (const [model, id] of handles)
                model.disconnect(id);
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
 * Dispatches verified keyboard shortcuts natively on Wayland / XWayland via
 * Clutter's built-in VirtualInputDevice keyboard (zero external binaries).
 */
export class ShortcutDispatcher {
    constructor() {
        this._keyboard = null;
        this._pendingTimers = new Set();
    }

    _ensureKeyboard() {
        if (!this._keyboard) {
            const seat = Clutter.get_default_backend().get_default_seat();
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        return this._keyboard;
    }

    sendToWindow(metaWindow, keyNames = []) {
        if (!metaWindow || !Array.isArray(keyNames) || keyNames.length === 0)
            return;
        const keyvals = keyNames
            .map(name => Clutter.keyval_from_name(name))
            .filter(kv => kv && kv !== Clutter.KEY_VoidSymbol);
        if (keyvals.length === 0)
            return;

        metaWindow.activate(global.get_current_time());

        const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            this._pendingTimers.delete(tid);
            try {
                const kb = this._ensureKeyboard();
                const nowUs = GLib.get_monotonic_time();
                for (const kv of keyvals)
                    kb.notify_keyval(nowUs, kv, Clutter.KeyState.PRESSED);
                for (let i = keyvals.length - 1; i >= 0; i--)
                    kb.notify_keyval(nowUs + 15000, keyvals[i], Clutter.KeyState.RELEASED);
            } catch {
                // Ignore if virtual input is unavailable in headless mode
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(tid);
    }

    destroy() {
        for (const tid of this._pendingTimers)
            GLib.source_remove(tid);
        this._pendingTimers.clear();
        this._keyboard = null;
    }
}
