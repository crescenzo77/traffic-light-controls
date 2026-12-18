#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs every test. Set TLC_SKIP_SHELL=1 to skip the headless GNOME Shell E2E run.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
# shellcheck source=scripts/cleanup.sh
. "$root/scripts/cleanup.sh"
failed=0
shell_lib=/usr/lib/gnome-shell

step() {
    echo "== $*"
    local output rc
    output=$(mktemp) || { failed=1; return; }
    "$@" >"$output" 2>&1
    rc=$?
    grep -vE 'MESA|DRI3|dbind|Gdk-Message|Glycin|^$' "$output" || true
    if grep -Eq 'GLib(-GObject|-GIO)?-CRITICAL|Gjs-CRITICAL|^not ok ' "$output"; then
        echo "!! runtime diagnostic in $*"
        rc=1
    fi
    rm -f "$output"
    if [ "$rc" != 0 ]; then
        echo "!! step failed (exit $rc): $*"
        failed=1
    fi
}

# shellcheck disable=SC2329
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
    cleanup_test_dir "$dir" || return 1
    return "$rc"
}

# shellcheck disable=SC2329
xvfb() { hermetic xvfb-run -a -s '-screen 0 1280x800x24' "$@"; }

if [ -x node_modules/.bin/eslint ]; then
    step node_modules/.bin/eslint src tests
else
    echo "Lint skipped (install the pinned ESLint with npm ci)"
fi
step gjs -m tests/unit.test.js
step timeout 60s gjs -m tests/safety.test.js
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
    step sh tests/multimonitor-smoke.sh
fi

if [ $failed = 0 ]; then echo "ALL TESTS PASSED"; else echo "SOME TESTS FAILED"; fi
exit $failed
