#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Menu bar on every monitor, checked in a real headless GNOME Shell with two
# virtual monitors and a throwaway home directory:
#   - the second monitor gets one bar, at its top edge and full width
#   - the bar reserves its space: that monitor's work area starts below it
#   - it shows the focused app's menus, dimmed while the focused window is on
#     the other monitor
#   - turning appmenu-all-monitors off removes it and frees the space
#   - disabling the extension leaves nothing behind
# The shell runs in unsafe mode so the test can read its state through
# org.gnome.Shell.Eval. That is only for this throwaway session.
# Checks are passed as strings that `check` and `wait_for` evaluate later.
# shellcheck disable=SC2016,SC2034,SC2329
set -eu

if [ "${1:-}" != --inner ]; then
    here=$(cd "$(dirname "$0")/.." && pwd)
    work=$(mktemp -d "${TMPDIR:-/tmp}/tlc-pro-mm-XXXXXX")
    run=$(mktemp -d "${TLC_RUN_PARENT:-/tmp}/tlcm-XXXXXX")
    trap 'fusermount3 -u "$run/doc" 2>/dev/null || fusermount -u "$run/doc" 2>/dev/null || true; rm -rf "$work" "$run" 2>/dev/null || true' EXIT

    export HOME="$work/home"
    export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
    export XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
    export XDG_RUNTIME_DIR="$run"
    mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
    unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS

    uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$here/src/metadata.json")
    dest="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
    gnome-extensions pack "$here/src" --extra-source=lib --extra-source=stylesheet.css \
        --out-dir="$work" --force >/dev/null
    mkdir -p "$dest"
    unzip -q "$work/$uuid.shell-extension.zip" -d "$dest"
    glib-compile-schemas "$dest/schemas"

    export TLC_UUID="$uuid" TLC_SCHEMAS="$dest/schemas" TLC_WORK="$work"
    dbus-run-session -- sh "$0" --inner
    exit $?
fi

fail=0
check() {
    if eval "$1"; then echo "ok - multimonitor: $2"; else echo "not ok - multimonitor: $2"; fail=1; fi
}
ext() { GSETTINGS_SCHEMA_DIR="$TLC_SCHEMAS" gsettings "$@"; }
wait_for() {
    i=0
    while ! eval "$1"; do
        i=$((i + 1))
        [ $i -gt 100 ] && return 1
        sleep 0.2
    done
}
# Evaluates JavaScript in the test shell and prints the result, without the
# JSON quotes Eval puts around strings.
js() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>/dev/null |
        sed -n "s/^(true, '\(.*\)')$/\1/p" | tr -d '"'
}
bars='Main.layoutManager.uiGroup.get_children().filter(a => a.has_style_class_name?.("tlc-pro-secondary-panel"))'
nbars() { js "$bars.length"; }
# "x,y,width,height" of the second monitor, its work area, and its bar.
mon1() { js 'const m = Main.layoutManager.monitors[1]; [m.x, m.y, m.width, m.height].join()'; }
work1() { js 'const w = Main.layoutManager.getWorkAreaForMonitor(1); [w.x, w.y, w.width, w.height].join()'; }
bar1() { js "const b = ${bars}[0]; [b.x, b.y, b.width, b.height].join()"; }
panelh() { js 'Main.panel.height'; }
# Menu buttons in the second monitor's bar (its first child is the menu strip).
menutitles() { amb '_views[0].entries.map(e => e.btn.label ?? e.btn.get_child().text).join("/")'; }
bar1menus() { js "${bars}[0].get_first_child().get_n_children()"; }
bar1opacity() { js "${bars}[0].opacity"; }
amb() { js "Main.extensionManager.lookup(\"$TLC_UUID\").stateObj._appMenuBar.$1"; }

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$TLC_UUID']"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'

gnome-shell --headless --wayland --no-x11 --unsafe-mode \
    --virtual-monitor 1280x800 --virtual-monitor 1024x768 \
    >"$TLC_WORK/shell.log" 2>&1 &
shell=$!

if ! wait_for "gnome-extensions info '$TLC_UUID' 2>/dev/null | grep -q 'State: ACTIVE'"; then
    echo "not ok - multimonitor: extension did not become active"
    tail -40 "$TLC_WORK/shell.log"
    kill $shell 2>/dev/null || true
    exit 1
fi
check '[ "$(js "Main.layoutManager.monitors.length")" = 2 ]' "two monitors in the test shell"

check 'wait_for "[ \"\$(nbars)\" = 1 ]"' "one extra bar, for the second monitor"
m=$(mon1)
h=$(panelh)
mx=${m%%,*}; rest=${m#*,}; my=${rest%%,*}; rest=${rest#*,}; mw=${rest%%,*}; mh=${rest#*,}
check '[ "$(bar1)" = "$mx,$my,$mw,$h" ]' "bar spans the top of the second monitor ($(bar1) vs $mx,$my,$mw,$h)"
check 'wait_for "[ \"\$(work1)\" = \"$mx,$((my + h)),$mw,$((mh - h))\" ]"' \
    "second monitor's work area starts below the bar ($(work1))"

# A focused window on the primary monitor: both bars show its menus, and the
# second monitor's bar is dimmed.
wl=
for sock in "$XDG_RUNTIME_DIR"/wayland-*; do
    [ -S "$sock" ] && { wl=$sock; break; }
done
if [ -n "$wl" ]; then
    # A GTK app with an exported menu bar (org.gtk.Menus), whose submenus
    # only load once subscribed to.
    WAYLAND_DISPLAY=$(basename "$wl") gjs -c '
        imports.gi.versions.Gtk = "4.0";
        const {Gio, GLib, Gtk} = imports.gi;
        const app = new Gtk.Application({application_id: "org.example.MMClient"});
        app.connect("startup", () => {
            const bar = new Gio.Menu();
            for (const title of ["Alpha", "Beta"]) {
                const menu = new Gio.Menu();
                menu.append(`${title} item`, "app.noop");
                bar.append_submenu(title, menu);
            }
            app.add_action(new Gio.SimpleAction({name: "noop"}));
            app.set_menubar(bar);
        });
        app.connect("activate", () => {
            new Gtk.ApplicationWindow({application: app, title: "MM_CLIENT", default_width: 500, default_height: 300}).present();
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60000, () => { app.quit(); return GLib.SOURCE_REMOVE; });
        });
        app.run([]);
    ' >/dev/null 2>&1 &
    client=$!
    check 'wait_for "[ \"\$(js \"global.display.focus_window?.get_title()\")\" = MM_CLIENT ]"' "test window has focus"
    # The shell starts in the overview, where the menus are hidden by design.
    js 'Main.overview.hide()' >/dev/null
    check 'wait_for "[ \"\$(js \"Main.overview.visible\")\" = false ]"' "overview closed"
    check 'wait_for "[ \"\$(js \"global.display.focus_window.get_monitor()\")\" = 0 ]"' "test window is on the primary monitor"
    check 'wait_for "[ \"\$(bar1menus)\" -gt 0 ]"' \
        "second monitor's bar shows the focused app's menus ($(bar1menus) buttons)"
    check 'wait_for "[ \"\$(bar1opacity)\" -lt 255 ]"' "second monitor's bar is dimmed ($(bar1opacity))"
    check 'wait_for "menutitles | grep -q /Alpha/Beta/"' "the app's exported menu bar is shown ($(menutitles))"

    # An open menu stays open when the bars are laid out again, e.g. after the
    # clock changes width.
    # Menus are filled when clicked, so click the button as a user would.
    amb '_views[1].entries[0].btn.emit("clicked", 1)' >/dev/null
    check '[ "$(amb "_views[1].entries[0].menu.isOpen")" = true ]' "clicking a menu in the second bar opens it"
    amb '_rebuildBar()' >/dev/null
    check '[ "$(amb "_views[1].entries[0].menu.isOpen")" = true ]' "an open menu survives a relayout"
    amb '_views[1].entries[0].menu.close(false)' >/dev/null

    # Moving the focused window to the second monitor makes that bar the
    # bright one and dims the menus in GNOME's top bar.
    js 'global.display.focus_window.move_to_monitor(1)' >/dev/null
    check 'wait_for "[ \"\$(bar1opacity)\" = 255 ]"' "focused window on the second monitor: its bar is bright"
    check 'wait_for "[ \"\$(amb _container.opacity)\" -lt 255 ]"' "and the primary menus are dimmed ($(amb _container.opacity))"
    kill $client 2>/dev/null || true
    wait $client 2>/dev/null || true
fi

ext set org.gnome.shell.extensions.traffic-light-controls-pro appmenu-all-monitors false
check 'wait_for "[ \"\$(nbars)\" = 0 ]"' "turning the setting off removes the bar"
check 'wait_for "[ \"\$(work1)\" = \"$m\" ]"' "and frees the second monitor's space"
ext set org.gnome.shell.extensions.traffic-light-controls-pro appmenu-all-monitors true
check 'wait_for "[ \"\$(nbars)\" = 1 ]"' "turning it back on restores the bar"

gnome-extensions disable "$TLC_UUID"
check 'wait_for "[ \"\$(nbars)\" = 0 ]"' "disabling removes the bar"
check 'wait_for "[ \"\$(work1)\" = \"$m\" ]"' "disabling frees the second monitor's space"

errors=$(grep -iE "traffic-light|JS ERROR|JS WARNING|CRITICAL" "$TLC_WORK/shell.log" | grep -vE "Failed to acquire|PipeWire|portal" || true)
check '[ -z "$errors" ]' "no extension errors or warnings in the shell log"
[ -n "$errors" ] && printf '%s\n' "$errors" | head -30

kill $shell 2>/dev/null || true
wait $shell 2>/dev/null || true
exit $fail
