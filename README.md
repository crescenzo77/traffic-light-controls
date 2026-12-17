# Traffic Light Window Controls

A GNOME Shell extension that puts close, minimize and maximize on the left of window title bars and draws them as red, yellow and green circles.

It changes only the window buttons. The top bar, clock, dock, indicators, Quick Settings and application menus are left alone.

An experimental, separate extension, **Pro**, lives in [`pro/`](pro/). It adds overlays for apps that draw their own title bars (Chrome, Electron apps), a focused-app menu bar in the top bar and a menu bar on every monitor. It is not on extensions.gnome.org.

![A libadwaita window with traffic-light controls](docs/screenshot-dark.png)

| | |
|---|---|
| Before (Ubuntu, libadwaita) | ![Stock buttons](docs/before-libadwaita-light.png) |
| After | ![Traffic lights](docs/after-libadwaita-light.png) |
| Pointer over the controls, dark style | ![Symbols on hover](docs/hover-libadwaita-dark.png) |
| Inactive window | ![Grey circles](docs/inactive-libadwaita-light.png) |
| GTK 3 app, Yaru theme | ![GTK 3](docs/after-gtk3-yaru.png) |

These images were rendered by the test suite with the stylesheet the extension generates.

## What it does

When enabled, the extension makes two changes. Disabling it undoes both.

1. **Button placement.** It sets `org.gnome.desktop.wm.preferences button-layout` to `close,minimize,maximize:` and saves your previous value first. When you disable it, your previous value comes back. If you changed the layout yourself in the meantime, your change is kept.
2. **Button styling.** It adds a marked block to the end of `~/.config/gtk-4.0/gtk.css` and `~/.config/gtk-3.0/gtk.css`:

   ```css
   /* >>> traffic-light-controls: managed by a GNOME Shell extension; edits inside this block are replaced >>> */
   ...
   /* <<< traffic-light-controls <<< */
   ```

   Everything outside the block is left as it is. Disabling removes the block. A file the extension created is deleted again if nothing else was added to it.

The styling only targets the close, minimize and maximize buttons. Other header-bar buttons, the title, colours, fonts, borders, corners and shadows stay as they are, and the header bar keeps its height.

| Property | Behaviour |
|---|---|
| Circle size | 14 logical px by default, adjustable from 12 to 16 |
| Gap between circles | 8 px by default, adjustable from 6 to 10 |
| First circle from the window edge | 13–14 px |
| Colours | `#FF5F57`, `#FEBC2E`, `#28C840` by default, adjustable |
| Symbols | Shown while the pointer is over the group or a button has keyboard focus. Can be set to always show. |
| Inactive windows | Neutral grey circles that follow the light or dark style. Hovering the controls shows the colours again. |
| Pressed | Darker colour |
| Click area | Wider and taller than the visible circle |
| High contrast | Symbols always shown, stronger ring |
| Reduced motion | No colour transition |
| Right-to-left languages | Mirrored placement |

## Limits

- **Open apps restart to pick up the look.** GTK reads `gtk.css` when an app starts. Button placement changes immediately.
- **Apps that draw their own title bars keep their own buttons.** This includes Chrome, Firefox, Electron apps such as Discord and VS Code, and some other toolkits. Many can be switched to the system title bar in their own settings.
- **Flatpak apps** see `gtk.css` only with access to it:

  ```sh
  flatpak override --user --filesystem=xdg-config/gtk-4.0:ro --filesystem=xdg-config/gtk-3.0:ro
  ```

  Snap apps generally cannot read it.
- **GTK 3 spacing.** GTK 3 header bars keep title buttons at least 6 px apart, so in GTK 3 apps the visible gap can't be smaller than `6 + (16 − circle size)` px. The defaults give exactly 8 px.
- **Symlinked `gtk.css` files are not modified.** They usually belong to a dotfiles repository or another theme. The preferences window says when this applies.
- **Lock screen.** The extension stays enabled on the lock screen (`unlock-dialog` session mode). Otherwise every lock would move all window buttons back to the right and rewrite `gtk.css` twice. It draws nothing on the lock screen.

## Install from source

```sh
scripts/build.sh
gnome-extensions install --force dist/traffic-light-controls@crescenzo77.github.io.shell-extension.zip
```

On Wayland, log out and back in so GNOME Shell sees the new extension, then:

```sh
gnome-extensions enable traffic-light-controls@crescenzo77.github.io
gnome-extensions prefs traffic-light-controls@crescenzo77.github.io   # optional settings
```

## Removing it

`gnome-extensions disable traffic-light-controls@crescenzo77.github.io` restores the button layout and removes the `gtk.css` blocks. Then `gnome-extensions uninstall traffic-light-controls@crescenzo77.github.io`.

If the extension can't run, for example after a GNOME upgrade that it doesn't support, restore by hand:

```sh
gsettings reset org.gnome.desktop.wm.preferences button-layout   # or set your old value
# then delete the lines between the two traffic-light-controls markers in
# ~/.config/gtk-4.0/gtk.css and ~/.config/gtk-3.0/gtk.css
```

## Tests

```sh
scripts/test.sh                 # everything
TLC_SKIP_SHELL=1 scripts/test.sh  # without the headless GNOME Shell run
```

| Test | What it checks |
|---|---|
| `tests/unit.test.js` | Option validation (no CSS injection through colours), generated selectors, the managed block round trip, and the save/restore rules for the button layout |
| `tests/files.test.js` | Real file edits in a temporary directory: create, keep user content, delete only files the extension created, never write through symlinks |
| `tests/render-gtk4.js` | Real libadwaita and plain GTK 4 header bars, light and dark: order, colours, size, gap, edge inset, unchanged header-bar height, symbols on hover only, pressed, inactive and inactive-hover states |
| `tests/render-gtk3.js` | The same for GTK 3 under Yaru, Yaru-dark and Adwaita |
| `tests/prefs.test.js` | The real preferences window: every control round-trips to GSettings, invalid layouts are rejected, handlers are disconnected on close |
| `tests/shell-smoke.sh` | A headless GNOME Shell with a throwaway home directory, installed from the packed zip: enable, settings change, disable, restore |

Requirements: `gjs`, `gnome-shell`, `xvfb-run`, GTK 3 and 4 and libadwaita typelibs. The render tests use `xvfb-run`, so no real display is needed.

## Publishing on extensions.gnome.org

The UUID (`traffic-light-controls@crescenzo77.github.io`) and homepage are set in `src/metadata.json`; the UUID can't change after publication. The licence is GPL-2.0-or-later (`LICENSE`). Tested on GNOME Shell 50.1 and 51.0 (Ubuntu 26.10).

For each release:

1. Raise `version-name` in `src/metadata.json` (extensions.gnome.org numbers uploads itself).
2. Run `scripts/test.sh` on a GNOME 50 and a GNOME 51 system, then `scripts/build.sh`.
3. Upload `dist/traffic-light-controls@crescenzo77.github.io.shell-extension.zip` at <https://extensions.gnome.org/upload/>.
4. Paste these reviewer notes into the submission:
   - The extension writes only `org.gnome.desktop.wm.preferences button-layout` and a marked block in the user's `gtk-3.0/gtk.css` and `gtk-4.0/gtk.css`. Both are restored in `disable()`.
   - File I/O is asynchronous and serialized. No subprocesses, no binaries, no network.
   - The `unlock-dialog` session mode avoids moving window buttons and rewriting `gtk.css` on every screen lock. Nothing is drawn on the lock screen.

## Layout

```text
src/                  the packaged extension
  extension.js        enable/disable, settings, button layout, file queue
  prefs.js            preferences window
  lib/css.js          stylesheet generation and the managed block (pure)
  lib/layout.js       save/restore rules for button-layout (pure)
  lib/cssFiles.js     asynchronous gtk.css edits
  schemas/            GSettings schema
tests/                see above
scripts/build.sh      packs dist/<uuid>.shell-extension.zip
scripts/test.sh       runs all tests
eslint.config.js      development lint settings (not packaged)
```
