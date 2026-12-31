#!/bin/sh
# sh build.sh WORK [VERSION]: installs Python and one release of aiortc into BIN/aiortc@VERSION,
# BIN being WORK/../../bin unless set. Needs uv.
set -eu
NEWEST=1.18.1
version=${2:-$NEWEST}
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
BIN=${BIN:-$work/../../bin}
mkdir -p "$BIN/aiortc@$version" && files=$(cd "$BIN/aiortc@$version" && pwd)
# The packages of the newest release are pinned at the top, those of the others in versions/.
lock=$src/requirements.txt
[ "$version" = "$NEWEST" ] || lock=$src/versions/$version/requirements.txt
if command -v cygpath >/dev/null; then work=$(cygpath -m "$work"); files=$(cygpath -m "$files"); lock=$(cygpath -m "$lock"); fi
export UV_CACHE_DIR="$work/uvcache" UV_PYTHON_INSTALL_DIR="$work/python"
uv python install 3.12.13
uv venv --clear --managed-python --python 3.12.13 "$files/venv"
python="$files/venv/Scripts/python.exe"
[ -x "$python" ] || python="$files/venv/bin/python"
uv pip install --python "$python" --compile-bytecode -r "$lock"
cp "$src/echo.py" "$files/echo.py"
