#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# End-to-end check in a real, headless GNOME Shell using a throwaway home
# directory. Never touches the calling user's settings or files.
#
#   enable  -> button layout saved and replaced, gtk.css blocks written,
#              existing user CSS kept
#   change  -> a colour change in the extension's settings reaches gtk.css
#   disable -> previous button layout restored, created file removed,
#              user's gtk.css back to its original text
# Checks are passed as strings that `check` and `wait_for` evaluate later.
# shellcheck disable=SC2016,SC2034
set -eu

if [ "${1:-}" != --inner ]; then
    here=$(cd "$(dirname "$0")/.." && pwd)
    work=$(mktemp -d "${TMPDIR:-/tmp}/tlc-shell-XXXXXX")
    # Wayland socket paths must stay under 108 bytes, so keep this one short.
    run=$(mktemp -d "${TLC_RUN_PARENT:-/tmp}/tlc-XXXXXX")
    trap 'rm -rf "$work" "$run"' EXIT

    export HOME="$work/home"
    export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
    export XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
    export XDG_RUNTIME_DIR="$run"
    mkdir -p "$XDG_CONFIG_HOME/gtk-3.0" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
    unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS

    uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$here/src/metadata.json")
    dest="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
    # Install from a freshly packed bundle, so a missing file in the package
    # fails here too. gnome-extensions install would compile the schema.
    gnome-extensions pack "$here/src" --extra-source=lib --out-dir="$work" --force >/dev/null
    mkdir -p "$dest"
    unzip -q "$work/$uuid.shell-extension.zip" -d "$dest"
    glib-compile-schemas "$dest/schemas"

    printf '@define-color mine #123456;\nlabel.mine { color: @mine; }\n' \
        > "$XDG_CONFIG_HOME/gtk-3.0/gtk.css"
    cp "$XDG_CONFIG_HOME/gtk-3.0/gtk.css" "$work/original-gtk3.css"

    export TLC_UUID="$uuid" TLC_SCHEMAS="$dest/schemas" TLC_WORK="$work"
    dbus-run-session -- sh "$0" --inner
    exit $?
fi

# Inside the private D-Bus session.
fail=0
check() {
    if eval "$1"; then echo "ok - shell: $2"; else echo "not ok - shell: $2"; fail=1; fi
}
unquote() { tr -d "'"; }
ext() { GSETTINGS_SCHEMA_DIR="$TLC_SCHEMAS" gsettings "$@"; }
extget() { ext get org.gnome.shell.extensions.traffic-light-controls "$1" | unquote; }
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
echo "ok - shell: extension is ACTIVE in $(gnome-shell --version)"

wait_for '[ -f "$gtk4" ] && grep -q traffic-light-controls "$gtk3"' || true
check '[ "$(layout)" = "close,minimize,maximize:" ]' "button layout set ($(layout))"
check '[ "$(extget saved-button-layout)" = "appmenu:close" ]' "previous layout saved ($(extget saved-button-layout))"
check 'grep -q "windowcontrols > button.close > image" "$gtk4"' "GTK 4 block written to a new gtk-4.0/gtk.css"
check 'grep -q "label.mine" "$gtk3" && grep -q "titlebutton.close" "$gtk3"' "GTK 3 block appended, user CSS kept"
check 'extget created-css-files | grep -q gtk-4.0 && ! extget created-css-files | grep -q gtk-3.0' \
    "only gtk-4.0/gtk.css recorded as created"

ext set org.gnome.shell.extensions.traffic-light-controls close-color '#AA0000'
check 'wait_for "grep -q \"#AA0000\" \"$gtk4\""' "colour change reaches gtk.css"
check 'grep -q "transition: background-color" "$gtk4"' "transitions on by default"
gsettings set org.gnome.desktop.a11y.interface reduced-motion reduce
check 'wait_for "! grep -q \"transition: background-color\" \"$gtk4\""' "reduced motion removes transitions"
gsettings reset org.gnome.desktop.a11y.interface reduced-motion

gnome-extensions disable "$TLC_UUID"
wait_for '[ ! -f "$gtk4" ]' || true
check '[ "$(layout)" = "appmenu:close" ]' "button layout restored ($(layout))"
check '[ ! -e "$gtk4" ]' "created gtk-4.0/gtk.css removed"
check 'cmp -s "$gtk3" "$TLC_WORK/original-gtk3.css"' "gtk-3.0/gtk.css is byte-identical to the original"
check '[ "$(extget saved-button-layout-valid)" = false ]' "saved layout cleared"

gnome-extensions enable "$TLC_UUID"
wait_for '[ -f "$gtk4" ]' || true
gsettings set org.gnome.desktop.wm.preferences button-layout ':close'
gnome-extensions disable "$TLC_UUID"
sleep 1
check '[ "$(layout)" = ":close" ]' "a layout the user changed while enabled is kept ($(layout))"

# Also catch GLib criticals, e.g. reading a settings key with the wrong type.
errors=$(grep -iE "traffic-light|JS ERROR|JS WARNING|g_variant_|g_settings_|GLib-GIO-CRITICAL" "$TLC_WORK/shell.log" || true)
check '[ -z "$errors" ]' "no extension errors or warnings in the shell log"
[ -n "$errors" ] && printf '%s\n' "$errors" | head -20

kill $shell 2>/dev/null || true
wait $shell 2>/dev/null || true
exit $fail
