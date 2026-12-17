#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Regenerates the README screenshots in docs/. Starts a throwaway headless
# GNOME Shell with two monitors and Pro enabled, opens two small demo apps that
# export real menus, and captures the traffic lights and the top bars.
# The shell runs in unsafe mode only so this script may take screenshots and
# drive the session through org.gnome.Shell.Eval.
#
#   scripts/screenshots.sh            writes docs/*.png
# Checks are passed as strings that wait_for evaluates later.
# shellcheck disable=SC2016
set -eu

if [ "${1:-}" != --inner ]; then
    here=$(cd "$(dirname "$0")/.." && pwd)
    work=$(mktemp -d "${TMPDIR:-/tmp}/tlc-pro-shots-XXXXXX")
    run=$(mktemp -d "${TLC_RUN_PARENT:-/tmp}/tlcs-XXXXXX")
    trap 'fusermount3 -u "$run/doc" 2>/dev/null || fusermount -u "$run/doc" 2>/dev/null || true; rm -rf "$work" "$run" 2>/dev/null || true' EXIT

    export HOME="$work/home"
    export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
    export XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
    export XDG_RUNTIME_DIR="$run"
    mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME/applications" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
    unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS

    uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$here/src/metadata.json")
    dest="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
    gnome-extensions pack "$here/src" --extra-source=lib --extra-source=stylesheet.css \
        --out-dir="$work" --force >/dev/null
    mkdir -p "$dest"
    unzip -q "$work/$uuid.shell-extension.zip" -d "$dest"
    glib-compile-schemas "$dest/schemas"

    # Desktop entries give the demo apps their names in the top bar.
    for app in Notes Sketch; do
        printf '[Desktop Entry]\nType=Application\nName=%s\nExec=true\nIcon=text-editor\n' "$app" \
            > "$XDG_DATA_HOME/applications/org.example.$app.desktop"
    done

    mkdir -p "$here/docs"
    export TLC_UUID="$uuid" TLC_WORK="$work" TLC_DOCS="$here/docs"
    dbus-run-session -- sh "$0" --inner
    exit $?
fi

wait_for() {
    i=0
    while ! eval "$1"; do
        i=$((i + 1))
        [ $i -gt 100 ] && { echo "timed out: $1" >&2; tail -20 "$TLC_WORK/demo.log" >&2 2>/dev/null; return 1; }
        sleep 0.2
    done
}
js() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>/dev/null |
        sed -n "s/^(true, '\(.*\)')$/\1/p" | tr -d '"'
}
amb() { js "Main.extensionManager.lookup(\"$TLC_UUID\").stateObj._appMenuBar.$1"; }
win() { js "global.display.list_all_windows().find(w => w.get_title() === \"$1\").$2"; }
shot() {
    gdbus call --session --dest org.gnome.Shell.Screenshot --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$TLC_WORK/$1.png" >/dev/null
    sleep 0.3
}

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$TLC_UUID']"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'
gsettings set org.gnome.desktop.interface enable-animations false
gsettings set org.gnome.desktop.interface clock-show-weekday true
gsettings set org.gnome.desktop.notifications show-banners false

gnome-shell --headless --wayland --no-x11 --unsafe-mode \
    --virtual-monitor 1440x900 --virtual-monitor 1440x900 \
    >"$TLC_WORK/shell.log" 2>&1 &
shell=$!

wait_for "gnome-extensions info '$TLC_UUID' 2>/dev/null | grep -q 'State: ACTIVE'"
wait_for '[ -f "$XDG_CONFIG_HOME/gtk-4.0/gtk.css" ]'
js 'Main.overview.hide()' >/dev/null
wait_for '[ "$(js "Main.overview.visible")" = false ]'

wl=
for sock in "$XDG_RUNTIME_DIR"/wayland-*; do
    [ -S "$sock" ] && { wl=$sock; break; }
done
export WAYLAND_DISPLAY="${wl##*/}"

# A demo libadwaita app exporting a real menu bar (org.gtk.Menus), like
# GNOME apps that keep their menus in the top bar on other desktops.
cat > "$TLC_WORK/demo.js" <<'EOF'
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
const [name, menusJson, body] = ARGV;
const app = new Adw.Application({application_id: `org.example.${name}`});
app.connect('startup', () => {
    const bar = new Gio.Menu();
    for (const [title, items] of JSON.parse(menusJson)) {
        const menu = new Gio.Menu();
        for (const label of items) {
            const id = label.toLowerCase().replace(/[^a-z]/g, '');
            const action = new Gio.SimpleAction({name: id});
            app.add_action(action);
            menu.append(label, `app.${id}`);
        }
        bar.append_submenu(title, menu);
    }
    app.set_menubar(bar);
});
app.connect('activate', () => {
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar({title_widget: new Adw.WindowTitle({title: name})}));
    view.set_content(new Adw.StatusPage({icon_name: 'document-edit-symbolic', title: name, description: body}));
    const w = new Adw.ApplicationWindow({application: app, title: name, default_width: 640, default_height: 400});
    w.set_content(view);
    w.present();
    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 120, () => app.quit());
});
app.run([]);
EOF
demo() { gjs -m "$TLC_WORK/demo.js" "$@" >>"$TLC_WORK/demo.log" 2>&1 & }
demo Sketch '[["File",["New Drawing","Open…","Export…"]],["Image",["Resize…","Rotate","Flip"]]]' \
    'Second monitor'
wait_for '[ "$(win Sketch get_title\(\))" = Sketch ]'
demo Notes '[["File",["New Note","Open…","Save","Print…"]],["Edit",["Undo","Redo","Cut","Copy","Paste"]],["View",["Zoom In","Zoom Out","Show Sidebar"]],["Help",["Keyboard Shortcuts","About Notes"]]]' \
    'Primary monitor'
wait_for '[ "$(js "global.display.focus_window?.get_title()")" = Notes ]'
wait_for '[ "$(amb "_views.length")" = 2 ]'
# Fixed places: Notes clear of the open menu on the primary, Sketch on the second.
place() {
    win "$1" "move_to_monitor($2)" >/dev/null
    win "$1" "move_frame(true, $3, $4)" >/dev/null
    wait_for "[ \"\$(win $1 get_monitor\(\))\" = $2 ]"
}
place Notes 0 480 90
place Sketch 1 1600 150
win Notes 'activate(global.get_current_time())' >/dev/null
wait_for '[ "$(js "global.display.focus_window?.get_title()")" = Notes ]'
wait_for '[ "$(amb "_views[1].entries.length")" -ge 5 ]'
sleep 1
rect() { js "(r => [r.x, r.y, r.width, r.height].join(\",\"))(global.display.list_all_windows().find(w => w.get_title() === \"$1\").get_frame_rect())"; }
notes_rect=$(rect Notes)
sketch_rect=$(rect Sketch)

# 1. Both monitors: Notes focused on the primary, the second bar dimmed.
shot desktop-notes-focused
# 2. A menu open from the top bar.
amb '_views[0].entries[1].btn.emit("clicked", 1)' >/dev/null
sleep 0.6
shot menu-open
amb '_views[0].entries[1].menu.close(false)' >/dev/null
# 3. Focus on the second monitor: its bar is bright, the primary's menus dim.
win Sketch 'activate(global.get_current_time())' >/dev/null
wait_for '[ "$(js "global.display.focus_window?.get_title()")" = Sketch ]'
sleep 1
shot desktop-sketch-focused

kill $shell 2>/dev/null || true
wait $shell 2>/dev/null || true

# Crops for the README.
python3 -I - "$TLC_WORK" "$TLC_DOCS" "$notes_rect" "$sketch_rect" <<'EOF'
import sys
from PIL import Image
work, docs = sys.argv[1], sys.argv[2]
notes = [int(v) for v in sys.argv[3].split(',')]
sketch = [int(v) for v in sys.argv[4].split(',')]
def load(n):
    return Image.open(f'{work}/{n}.png').convert('RGB')
def save(img, n, width=None):
    if width and img.width > width:
        img = img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)
    img.save(f'{docs}/{n}.png', optimize=True)
    print(f'{docs}/{n}.png {img.width}x{img.height}')

a = load('desktop-notes-focused')
b = load('desktop-sketch-focused')
m = load('menu-open')
save(a, 'pro-two-monitors', width=1600)
save(b, 'pro-two-monitors-focus-moved', width=1600)
# Open menu: top-left of the primary monitor.
save(m.crop((0, 0, 1180, 540)), 'pro-menu-open')
# Traffic lights: the left end of a window's header bar, with a little margin.
def header(img, rect, width=300, height=64):
    x, y = rect[0], rect[1]
    return img.crop((x - 12, y - 12, x + width, y + height))
save(header(a, notes), 'pro-traffic-lights-active')
save(header(a, sketch), 'pro-traffic-lights-inactive')
EOF
