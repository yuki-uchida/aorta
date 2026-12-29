#!/bin/sh
# uvicorn with httptools and websockets in a venv of its own. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is that of uvicorn; `locks/VERSION.txt` pins it with the httptools and websockets of its time.
# Needs uv and a Python 3.12, which uv finds or fetches. Nothing is compiled.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
version=${2:-0.58.0}
[ -f "$here/locks/$version.txt" ] || { echo "no pinned uvicorn $version" >&2; exit 1; }
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin/uvicorn@$version
mkdir -p "$out"
[ -d "$out/venv" ] || uv venv -q --python 3.12 "$out/venv"
VIRTUAL_ENV="$out/venv" uv pip install -q --no-deps --cache-dir "$work/uv-cache" -r "$here/locks/$version.txt"
cp "$here/app.py" "$out/"
rm -rf "$work/uv-cache"
du -sh "$out/venv/Lib/site-packages"
