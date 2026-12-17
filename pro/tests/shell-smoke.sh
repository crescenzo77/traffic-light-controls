#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Full end-to-end test in a real headless GNOME Shell (Wayland) using a
# throwaway home directory. Verifies:
#   - Extension activates cleanly from the packed zip
#   - GTK 4, GTK 3, Flatpak overrides and Firefox userChrome.css + user.js sync
#   - Live Wayland non-GTK window gets a compositor overlay, appears in
#     detected-windows as overlaid, and survives live settings/rule edits
#   - Disable tears down overlays, restores button-layout, deletes created files,
#     and leaves pre-existing user files byte-identical
#   - Zero JS errors or warnings in GNOME Shell logs
# shellcheck disable=SC2016,SC2034
set -eu

if [ "${1:-}" != --inner ]; then
    here=$(cd "$(dirname "$0")/.." && pwd)
    work=$(mktemp -d "${TMPDIR:-/tmp}/tlc-pro-shell-XXXXXX")
    run=$(mktemp -d "${TLC_RUN_PARENT:-/tmp}/tlcp-XXXXXX")
    trap 'fusermount3 -u "$run/doc" 2>/dev/null || fusermount -u "$run/doc" 2>/dev/null || true; rm -rf "$work" "$run" 2>/dev/null || true' EXIT

    export HOME="$work/home"
    export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
    export XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
    export XDG_RUNTIME_DIR="$run"
    mkdir -p "$XDG_CONFIG_HOME/gtk-3.0" \
        "$XDG_DATA_HOME/flatpak/overrides" \
        "$HOME/.mozilla/firefox/test.default-release" \
        "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
    unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS

    uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$here/src/metadata.json")
    dest="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
    gnome-extensions pack "$here/src" --extra-source=lib --extra-source=stylesheet.css \
        --out-dir="$work" --force >/dev/null
    mkdir -p "$dest"
    unzip -q "$work/$uuid.shell-extension.zip" -d "$dest"
    glib-compile-schemas "$dest/schemas"

    # Seed pre-existing user files to verify byte-identical restoration.
    printf '@define-color mine #123456;\nlabel.mine { color: @mine; }\n' \
        > "$XDG_CONFIG_HOME/gtk-3.0/gtk.css"
    cp "$XDG_CONFIG_HOME/gtk-3.0/gtk.css" "$work/original-gtk3.css"

    printf '[Environment]\nMY_VAR=1\n\n[Context]\nfilesystems=home;\n' \
        > "$XDG_DATA_HOME/flatpak/overrides/global"
    cp "$XDG_DATA_HOME/flatpak/overrides/global" "$work/original-flatpak.global"

    printf '[Profile0]\nName=default\nIsRelative=1\nPath=test.default-release\n' \
        > "$HOME/.mozilla/firefox/profiles.ini"

    export TLC_UUID="$uuid" TLC_SCHEMAS="$dest/schemas" TLC_WORK="$work"
    dbus-run-session -- sh "$0" --inner
    exit $?
fi

fail=0
check() {
    if eval "$1"; then echo "ok - shell: $2"; else echo "not ok - shell: $2"; fail=1; fi
}
unquote() { tr -d "'"; }
ext() { GSETTINGS_SCHEMA_DIR="$TLC_SCHEMAS" gsettings "$@"; }
extget() { ext get org.gnome.shell.extensions.traffic-light-controls-pro "$1" | unquote; }
layout() { gsettings get org.gnome.desktop.wm.preferences button-layout | unquote; }
wait_for() {
    i=0
    while ! eval "$1"; do
        i=$((i + 1))
        [ $i -gt 100 ] && return 1
        sleep 0.2
    done
}

gtk4="$XDG_CONFIG_HOME/gtk-4.0/gtk.css"
gtk3="$XDG_CONFIG_HOME/gtk-3.0/gtk.css"
fp="$XDG_DATA_HOME/flatpak/overrides/global"
ff_css="$HOME/.mozilla/firefox/test.default-release/chrome/userChrome.css"
ff_js="$HOME/.mozilla/firefox/test.default-release/user.js"

gsettings set org.gnome.desktop.wm.preferences button-layout 'appmenu:close'
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$TLC_UUID']"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'

gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 \
    >"$TLC_WORK/shell.log" 2>&1 &
shell=$!

if ! wait_for "gnome-extensions info '$TLC_UUID' 2>/dev/null | grep -q 'State: ACTIVE'"; then
    echo "not ok - shell: extension did not become active"
    gnome-extensions info "$TLC_UUID" 2>&1 || true
    tail -40 "$TLC_WORK/shell.log"
    kill $shell 2>/dev/null || true
    exit 1
fi
echo "ok - shell: Pro extension is ACTIVE in $(gnome-shell --version)"

wait_for '[ -f "$gtk4" ] && [ -f "$ff_css" ] && grep -q "xdg-config/gtk-4.0:ro" "$fp"' || true
check '[ "$(layout)" = "close,minimize,maximize:" ]' "button layout set ($(layout))"
check 'grep -q "windowcontrols > button.close > image" "$gtk4"' "GTK 4 block written"
check 'grep -q "label.mine" "$gtk3" && grep -q "titlebutton.close" "$gtk3"' "GTK 3 block appended, user CSS kept"
check 'grep -q "MY_VAR=1" "$fp" && grep -q "xdg-config/gtk-4.0:ro" "$fp" && grep -q "xdg-config/gtk-3.0:ro" "$fp"' "Flatpak override added while keeping user config"
check 'grep -q "titlebar-close" "$ff_css" && grep -q "legacyUserProfileCustomizations" "$ff_js"' "Firefox userChrome.css and user.js written"
check 'wait_for "gdbus call --session --dest com.canonical.AppMenu.Registrar --object-path /com/canonical/AppMenu/Registrar --method com.canonical.AppMenu.Registrar.GetMenus >/dev/null 2>&1"' \
    "com.canonical.AppMenu.Registrar exported on session bus"

# Launch a real Wayland window without gtk_application_id (simulating Chrome/Electron/Qt)
# and verify OverlayManager detects and overlays it cleanly!
wl=$(ls "$XDG_RUNTIME_DIR"/wayland-* 2>/dev/null | head -n1 || true)
if [ -n "$wl" ]; then
    wl_base=$(basename "$wl")
    WAYLAND_DISPLAY="$wl_base" gjs -c '
        imports.gi.versions.Gtk = "4.0";
        const {Gtk, Gdk, GLib} = imports.gi;
        Gtk.init();
        const css = new Gtk.CssProvider();
        css.load_from_string("window { background-color: #243447; }");
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_USER);
        const w = new Gtk.Window({title: "PRO_OVERLAY_CLIENT", default_width: 640, default_height: 420});
        w.present();
        const loop = new GLib.MainLoop(null, false);
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4500, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
        loop.run();
    ' >/dev/null 2>&1 &
    client=$!

    check 'wait_for "extget detected-windows | grep -q \"\\\"overlaid\\\":true\""' \
        "compositor overlay attached to live Wayland non-GTK window"

    # Live per-app rule update + compact menu toggle while window is open.
    ext set org.gnome.shell.extensions.traffic-light-controls-pro overlay-app-rules '{"gjs":{"corner":"right","maskMode":"pill","eraseOpposite":true}}'
    check 'wait_for "extget detected-windows | grep -q \"\\\"corner\\\":\\\"right\\\"\""' \
        "live per-app rule updates overlay corner in real time"
    ext set org.gnome.shell.extensions.traffic-light-controls-pro appmenu-compact-only true
    sleep 0.3
    ext set org.gnome.shell.extensions.traffic-light-controls-pro appmenu-compact-only false

    kill $client 2>/dev/null || true
    wait $client 2>/dev/null || true
fi

# Live colour change reaches gtk.css and Firefox userChrome.css.
ext set org.gnome.shell.extensions.traffic-light-controls-pro close-color '#AA0000'
check 'wait_for "grep -q \"#AA0000\" \"$gtk4\" && grep -q \"#AA0000\" \"$ff_css\""' \
    "colour change reaches GTK 4 and Firefox stylesheets"

# Disable and verify complete clean teardown & restoration.
gnome-extensions disable "$TLC_UUID"
wait_for '[ ! -f "$gtk4" ] && [ ! -f "$ff_css" ] && ! grep -q "xdg-config/gtk-4.0:ro" "$fp"' || true
check '[ "$(layout)" = "appmenu:close" ]' "button layout restored ($(layout))"
check '[ ! -e "$gtk4" ]' "created gtk-4.0/gtk.css removed"
check 'cmp -s "$gtk3" "$TLC_WORK/original-gtk3.css"' "gtk-3.0/gtk.css restored byte-identical"
check 'cmp -s "$fp" "$TLC_WORK/original-flatpak.global"' "Flatpak global override restored byte-identical"
check '[ ! -e "$ff_css" ] && [ ! -e "$ff_js" ]' "created Firefox userChrome.css and user.js removed"
check 'wait_for "! gdbus call --session --dest com.canonical.AppMenu.Registrar --object-path /com/canonical/AppMenu/Registrar --method com.canonical.AppMenu.Registrar.GetMenus >/dev/null 2>&1"' \
    "com.canonical.AppMenu.Registrar cleanly released on disable"

errors=$(grep -iE "traffic-light|JS ERROR|JS WARNING|CRITICAL" "$TLC_WORK/shell.log" | grep -vE "Failed to acquire|PipeWire|portal" || true)
check '[ -z "$errors" ]' "no extension errors or warnings in the shell log"
[ -n "$errors" ] && printf '%s\n' "$errors" | head -30

kill $shell 2>/dev/null || true
wait $shell 2>/dev/null || true
exit $fail
