#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Packs the extension into dist/<uuid>.shell-extension.zip for upload to
# extensions.gnome.org or local installation with:
#   gnome-extensions install --force dist/<uuid>.shell-extension.zip
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$root/src/metadata.json")
mkdir -p "$root/dist"

gnome-extensions pack "$root/src" \
    --extra-source=lib \
    --out-dir="$root/dist" \
    --force

zip="$root/dist/$uuid.shell-extension.zip"
# GNOME Shell 44+ compiles schemas itself; extensions.gnome.org asks that
# compiled schemas are not shipped.
zip -q -d "$zip" 'schemas/gschemas.compiled' >/dev/null 2>&1 || true
echo "$zip"
unzip -l "$zip"
