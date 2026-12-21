#!/bin/sh
# Zips workflow/ into IsItDown.alfredworkflow (a zip of the folder's
# contents, info.plist at the root). Double-click the result to install.
# macOS ships `zip`; the python3 fallback is for CI and Linux.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/IsItDown.alfredworkflow"
rm -f "$out"
if command -v zip >/dev/null 2>&1; then
  (cd "$here/workflow" && zip -qr -X "$out" . -x '.*' '*/.DS_Store')
else
  python3 - "$here/workflow" "$out" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1:3]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in sorted(os.walk(src)):
        for f in sorted(files):
            if f.startswith("."):
                continue
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p, src))
PY
fi
echo "$out"
