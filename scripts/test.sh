#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs every test. The render, preferences and shell tests need xvfb-run and
# an installed GNOME Shell; set TLC_SKIP_SHELL=1 to skip the headless shell.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
failed=0
shell_lib=/usr/lib/gnome-shell

step() {
    echo "== $*"
    "$@" 2>&1 | { grep -vE 'MESA|DRI3|dbind|Gdk-Message|Glycin|^$' || true; }
    local rc=${PIPESTATUS[0]}
    if [ "$rc" != 0 ]; then
        echo "!! step failed (exit $rc): $*"
        failed=1
    fi
}
# Keeps the desktop's own settings out of the render and preferences tests:
# its theme and icon theme (read through the settings portal on the user bus)
# and its ~/.config/gtk-*/gtk.css, which GTK loads by itself.
# shellcheck disable=SC2329 # called through step
hermetic() {
    local dir rc
    dir=$(mktemp -d) || return 1
    if ! mkdir -m 700 "$dir/run" || ! mkdir "$dir/config"; then
        rm -rf "$dir"
        return 1
    fi
    env -u DBUS_SESSION_BUS_ADDRESS -u WAYLAND_DISPLAY -u DISPLAY -u GTK_THEME \
        XDG_RUNTIME_DIR="$dir/run" XDG_CONFIG_HOME="$dir/config" GSETTINGS_BACKEND=memory \
        dbus-run-session -- "$@"
    rc=$?
    rm -rf "$dir"
    return "$rc"
}
# shellcheck disable=SC2329 # called through step
xvfb() { hermetic xvfb-run -a -s '-screen 0 1280x800x24' "$@"; }

step gjs -m tests/unit.test.js
step gjs -m tests/files.test.js
for mode in "adw light" "adw dark" "gtk light" "gtk dark"; do
    # shellcheck disable=SC2086
    step xvfb gjs -m tests/render-gtk4.js $mode
done
for theme in Yaru Yaru-dark Adwaita; do
    if [ -d "/usr/share/themes/$theme" ] || [ "$theme" = Adwaita ]; then
        step xvfb gjs -m tests/render-gtk3.js "$theme"
    fi
done
step xvfb env GI_TYPELIB_PATH="$shell_lib/girepository-1.0" \
    LD_LIBRARY_PATH="$shell_lib" gjs -m tests/prefs.test.js
if [ "${TLC_SKIP_SHELL:-0}" != 1 ]; then
    step sh tests/shell-smoke.sh
fi

if [ $failed = 0 ]; then echo "ALL TESTS PASSED"; else echo "SOME TESTS FAILED"; fi
exit $failed
