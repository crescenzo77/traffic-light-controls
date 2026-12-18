#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Only include runtime sources. Stable order, timestamps and permissions make
# the same checkout reproducible across rebuilds.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
glib-compile-schemas --strict --dry-run "$root/src/schemas"
python3 -I - "$root/src" "${TLC_BUILD_DIR:-$root/dist}" <<'PY'
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

src, out = map(Path, sys.argv[1:])
metadata = json.loads((src / "metadata.json").read_text())
paths = ["metadata.json", "extension.js", "prefs.js",
         "schemas/" + metadata["settings-schema"] + ".gschema.xml"]
paths.extend("lib/" + path.name for path in (src / "lib").glob("*.js"))
if (src / "stylesheet.css").exists():
    paths.append("stylesheet.css")
out.mkdir(exist_ok=True, parents=True)
target = out / (metadata["uuid"] + ".shell-extension.zip")
with TemporaryDirectory(dir=out) as work:
    temp = Path(work) / "bundle.zip"
    with ZipFile(temp, "w") as archive:
        for name in sorted(paths):
            path = src / name
            if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(src):
                raise SystemExit(f"Missing or unsafe source {path}")
            info = ZipInfo(name)
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
    temp.chmod(0o644)
    temp.replace(target)
print(target)
PY
