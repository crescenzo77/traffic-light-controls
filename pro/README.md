# Traffic Light Window Controls Pro

A multi-layer GNOME Shell extension (GNOME 50 & 51) that brings macOS-style red, yellow, and green window controls to **all** desktop applications — including apps whose toolkits ignore `gtk.css`, such as **Google Chrome (apt & Flatpak)**, **T3 Code**, **Codex / ChatGPT**, **VS Code**, **Discord**, **Element**, **Todoist**, **Qt Wayland (`QAdwaitaDecorations`)**, **Firefox**, and **Flatpak/Snap apps**.

Every change made by the extension is tracked and cleanly undone when disabled.

![Traffic lights on a focused window, with the app's File menu open from the macOS-style top bar](docs/pro-menu-open.png)

## Screenshots

**Traffic lights.** Red, yellow and green on the focused window; grey on the others.

| Focused window | Unfocused window |
|---|---|
| ![Red, yellow and green window buttons](docs/pro-traffic-lights-active.png) | ![Grey window buttons on an unfocused window](docs/pro-traffic-lights-inactive.png) |

**macOS-style top bar.** The focused app's name and menus (File, Edit, View, Help, Window) sit in the top bar next to Activities, read from the menus the app exports. With a second monitor, each one gets its own bar with the same menus and a clock. The bar on the monitor with the focused window is bright; the others are dimmed.

Notes focused on the left (primary) monitor:

![Two monitors, each with a top bar showing the Notes menus; the right bar is dimmed](docs/pro-two-monitors.png)

Sketch focused on the right monitor: both bars switch to Sketch's menus, and the menus on the left bar dim:

![Two monitors, each with a top bar showing the Sketch menus; the left bar is dimmed](docs/pro-two-monitors-focus-moved.png)

The screenshots come from a headless GNOME Shell with two demo apps; `scripts/screenshots.sh` regenerates them.

## Status

Pro is a separate, experimental extension with its own ID (`traffic-light-controls-pro@crescenzo77.github.io`). It is **not** on extensions.gnome.org; the published extension is the standard one in the [repository root](../), which changes only the window buttons. Don't run both at once.

Known issues:

- Firefox installed as a Flatpak keeps its profiles in `~/.var/app/org.mozilla.firefox/config/mozilla/firefox`, which Pro doesn't search yet, so it isn't styled.
- The `user.js` preference Pro sets for Firefox stays set after Pro is disabled (Firefox copies it into `prefs.js`).
- The Flatpak and Firefox adapters are on by default; they should be opt-in.
- The open-window list for the calibrator (`detected-windows`) is stored in GSettings and includes window titles.
- Shortcut-profile menu items send keys 50 ms after activating the window without checking it got focus.
- The Chrome cover patch can glitch on a monitor whose scale differs from the primary's, while the window is in use. Cause not yet known.

## How the 5-layer architecture works

| Layer | Target Apps | Mechanism | Undo on Disable |
|---|---|---|---|
| **1. Native GTK CSS** | GTK 4 / libadwaita apps, GTK 3 apps, and X11 server-decorated windows via `mutter-x11-frames` | Managed blocks in `~/.config/gtk-4.0/gtk.css` and `~/.config/gtk-3.0/gtk.css` | Removes managed blocks; deletes files only if this extension created them |
| **2. Flatpak CSS Override** | Flatpak GTK 3 & GTK 4 apps (e.g. Extension Manager, Remmina) | Adds `xdg-config/gtk-3.0:ro` and `xdg-config/gtk-4.0:ro` to `~/.local/share/flatpak/overrides/global` | Removes only the tokens this extension added; preserves all user entries |
| **3. Firefox Native Adapter** | Firefox (native apt, Flatpak, Snap) | Managed blocks in each profile's `chrome/userChrome.css` and `user.js` (`toolkit.legacyUserProfileCustomizations.stylesheets`) | Removes managed blocks; deletes files only if created by this extension |
| **4. Compositor Overwrite + Opposite-Corner Eraser** | **Chrome**, **T3 Code**, **Codex / ChatGPT**, **Discord**, **VS Code (custom)**, **Element**, **Todoist**, **Qt Wayland (VLC, qBittorrent, Moonlight)**, **Zoom**, **Telegram**, **Snap**, and custom-CSD apps | Z-ordered Cairo HiDPI `St.BoxLayout` overlays in `global.window_group` with **auto-sampled titlebar masking** plus an **independent opposite-corner button eraser patch** (e.g. erases & blocks Electron's top-right `— □ ×` while placing macOS traffic lights on the top-left) | Destroys all overlays and eraser patches, disconnects all signals, clears timers immediately |
| **5. Non-Displacing Top-Panel App Menu Bar** | Focused application on Ubuntu GNOME | Single self-contained item in the free space between `Activities` and the centered clock (`Main.panel._leftBox`). Reads real `org.gtk.Menus`, `org.gtk.Actions`, and `com.canonical.AppMenu.Registrar` / `dbusmenu` exports first; falls back to clearly labeled verified shortcut profiles (dispatched via native Clutter virtual keyboard) + always-genuine `Window` menu. Collapses **Full → Overflow (`⋯`) → Compact (`<App> ▾`) → Hidden** before ever shifting the clock or workspace indicator; never alters the dock, clock, or right indicators. | Unowns `com.canonical.AppMenu.Registrar`, destroys menus and virtual keyboard, removes panel item cleanly |

## Key Pro features

- **Auto-matched titlebar masking (`auto` mode):** Samples unobstructed pixels from the window's own titlebar using `Shell.Screenshot.pick_color` (with 6-point medoid filtering to ignore tab dividers/text) and paints an exact color-matched backdrop over the app's unstyled buttons. Separate colors are cached for focused and unfocused states, and re-sampled automatically on theme changes.
- **Alternative cover modes:** Switch globally or per-app between `Auto-match titlebar colour`, `Adaptive capsule pill`, `Custom solid colour`, or `Transparent`.
- **True per-window z-ordering:** Overlays live in `global.window_group` synced via `set_child_above_sibling` on `restacked`, so covering windows cleanly occlude background traffic lights. Overlays automatically hide during Overview, Fullscreen, Minimize, and workspace switches.
- **Crisp HiDPI Cairo rendering:** Vector circles, rings, and glyphs (`×`, `−`, diagonal arrows or `+`, plus restore arrows when maximized) stay razor-sharp at 100%, 125%, 150%, and 200% scaling.
- **Built-in calibrated presets:** Ships tuned presets for Chrome/Chromium/Brave/Edge/Vivaldi, T3 Code (`TITLEBAR_HEIGHT=40` WCO), ChatGPT/Codex (`height=36` WCO), Discord, Element, Todoist, VS Code, Cursor, Antigravity, Slack, Spotify, Obsidian, ONLYOFFICE, VLC, qBittorrent, Moonlight, Telegram, Zoom, and Firefox (fallback).
- **Live open-window calibrator:** Preferences → **Overwrite Engine** lists currently open apps and lets you tune mode, corner, mask style, X/Y inset, and cover width/height with instant live preview on screen.
- **Right-click quick menu on any overlaid traffic lights:** Maximize/Restore, Tile Left Half, Tile Right Half, Fullscreen, Always on Top, Resample Titlebar Color, Move Overlay Left/Right, Hide Overlay for this app, and Open Settings.
- **Alt+Click or Shift+Click Green:** Toggles Fullscreen directly.
- **Menu bar on every monitor:** As on macOS with extended displays, each non-primary monitor gets its own top bar with the focused app's menus and a clock. It reserves its space like GNOME's top bar, so maximized windows sit below it, and hides while a window on that monitor is fullscreen. The bar on the focused window's monitor is shown at full strength; the others are dimmed until the pointer is over them. Turn it off under Preferences → **Top Bar Menu** → *Show the menu bar on every monitor*.

## Build & Install

```sh
scripts/build.sh
# If migrating from the standard extension, disable it first so both do not edit gtk.css/button-layout together:
gnome-extensions disable traffic-light-controls@crescenzo77.github.io 2>/dev/null || true
gnome-extensions install --force dist/traffic-light-controls-pro@crescenzo77.github.io.shell-extension.zip
```

On Wayland, log out and back in so GNOME Shell discovers the new extension, then:

```sh
gnome-extensions enable traffic-light-controls-pro@crescenzo77.github.io
gnome-extensions prefs traffic-light-controls-pro@crescenzo77.github.io
```

## Tests

```sh
scripts/test.sh                 # unit, filesystem, GTK4/GTK3 render, prefs, and headless GNOME Shell E2E (one and two monitors)
TLC_SKIP_SHELL=1 scripts/test.sh
```
