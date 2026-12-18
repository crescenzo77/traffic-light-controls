# Traffic Light Window Controls Pro

Pro version **1.2.3** is an experimental extension for GNOME Shell 50 and 51. It adds overlays for applications that draw their own window controls, optional Firefox and Flatpak integration, and a focused-app menu on each monitor. Coverage depends on the application and its theme.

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

## Status and compatibility

Pro has its own UUID and is distributed separately from [Standard](../). Run only one edition at a time. Both use the GNOME button layout and GTK stylesheets.

## What changes

- **GTK and window layout.** Pro saves the previous button layout, including an unset default. It edits marked blocks in the GTK 3 and 4 `gtk.css` files. Restart GTK apps to see stylesheet changes. GTK 3 reveals symbols per button on hover or keyboard focus.
- **Overlays.** Chrome, Electron and Qt windows may need per-app adjustments. In preferences, select an app and tune the corner, cover size, vertical inset and maximized inset. An explicit vertical inset also applies to maximized windows unless you set a separate maximized value. Right-click the controls to resample the title bar or move them. Shift-click or Alt-click green to toggle fullscreen.
- **Color matching.** Automatic masking samples visible title-bar pixels and refreshes after movement, monitor changes and scaling changes. Busy tab strips can give uneven results. A solid color, pill or transparent mask is available per app. A virtual 133% and 100% monitor test covers a solid-color client. The physical mixed-scale Chrome issue still needs confirmation.
- **Menus.** Pro watches the focused application's exported GTK menus, actions and DBusMenu updates. When the focused window changes, it cancels outstanding reads. If a shared process has multiple registered menus, it needs a matching window ID. Optional shortcut profiles send keyboard input only while the same window is focused and Shell has released its menu grab. Keyboard layouts, application versions and custom key bindings can change the result.
- **Secondary monitors.** Optional bars reserve space at the top of each additional display. The active monitor is brighter. Disabling the bars removes the reserved space.
- **Window picker.** The `detected-windows` preference holds application identifiers and overlay information while Pro runs. It excludes window titles and resets on enable and disable.

## Optional adapters and migration

Both adapters default to off. Upgrades keep explicit settings, so check your choices in preferences.

**Flatpak** adds read-only access to the enabled GTK configuration directories in `~/.local/share/flatpak/overrides/global`. This applies to all Flatpaks. Pro tracks the permissions it added and removes those entries on disable. An existing denial is respected.

**Firefox** writes marked rules in `chrome/userChrome.css` in discovered native, Snap and Flatpak profiles, including the Flatpak `config/mozilla/firefox` and legacy `.mozilla/firefox` roots. To use custom browser CSS, review existing rules first, enable `toolkit.legacyUserProfileCustomizations.stylesheets` in Firefox `about:config` and restart the browser. This enables all custom stylesheets in that profile. Pro checks for opt-in and a successful CSS update before suppressing the overlay for that installation. A window cannot always be mapped to an individual profile.

Earlier Pro builds could enable this preference through `user.js`. Pro removes tracked legacy blocks, leaves other settings intact and never edits `prefs.js`. Firefox may already have saved the old value. Restore your previous value manually in `about:config` if appropriate, then restart Firefox. Pro cannot infer your previous choice.

## Build and install

Use Python 3.9 or newer and `glib-compile-schemas`. If migrating, disable Standard and wait for its CSS blocks to disappear first.

```sh
scripts/build.sh
gnome-extensions install --force dist/traffic-light-controls-pro@crescenzo77.github.io.shell-extension.zip
```

On Wayland, log out and back in so GNOME Shell discovers the new extension, then:

```sh
gnome-extensions enable traffic-light-controls-pro@crescenzo77.github.io
gnome-extensions prefs traffic-light-controls-pro@crescenzo77.github.io
```

## Removing Pro

Run `gnome-extensions disable traffic-light-controls-pro@crescenzo77.github.io`. Wait for the GTK and optional browser blocks and added Flatpak entries to disappear before logging out or uninstalling. Cleanup is asynchronous. It skips symlinks, invalid UTF-8, malformed blocks and other unsafe targets and logs the path. A failure in one file leaves the others eligible for cleanup. Correct the problem and enable and disable again to retry. Avoid simultaneous saves in another editor. Restore any previous Firefox preference as described above.

## GNOME Extensions review

- The extension runs during the regular desktop session. On lock it removes its overlays and menu widgets and restores managed configuration. On unlock it reapplies the user's settings.
- The optional Firefox and Flatpak adapters are off by default. The Firefox adapter writes a marked stylesheet block and requires the user's Firefox opt-in. The Flatpak adapter grants all Flatpaks read-only access to the selected GTK configuration directories and tracks only the permissions it adds.
- Title-bar color sampling runs locally and keeps only the sampled color. Menus use local session D-Bus. Optional shortcut profiles send input only after the extension's menu closes, while the same application window is focused.
- The submission ZIP contains the runtime JavaScript, stylesheet, metadata and GSettings schema. The extension uses no subprocesses or remote services.

## Tests

The tests use GJS, GTK 3 and 4, libadwaita, Xvfb, a private D-Bus session and headless GNOME Shell. The overlay test uses `gdctl` when available for mixed scales. The menu test checks live changes, shortcut dispatch, checked items, cancellation and reserved monitor space. The Shell tests run in isolated temporary homes.

```sh
npm ci                            # pinned lint tools, Node.js 22.13+
scripts/test.sh
TLC_SKIP_SHELL=1 scripts/test.sh   # omit headless Shell tests
```

The license is GPL-2.0-or-later.
