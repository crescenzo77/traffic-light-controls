#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Packs the Pro extension into dist/<uuid>.shell-extension.zip.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/dist"
mkdir -p "$out"

gnome-extensions pack "$root/src" \
    --extra-source=lib \
    --extra-source=stylesheet.css \
    --out-dir="$out" \
    --force

uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$root/src/metadata.json")
zip="$out/$uuid.shell-extension.zip"
echo "Packed $zip ($(wc -c < "$zip") bytes)"
unzip -l "$zip"
