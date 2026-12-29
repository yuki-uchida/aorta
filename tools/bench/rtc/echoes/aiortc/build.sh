#!/bin/sh
# sh build.sh WORK: installs Python and aiortc into WORK and writes WORK/run.txt. Needs uv.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
if command -v cygpath >/dev/null; then work=$(cygpath -m "$work"); fi
export UV_CACHE_DIR="$work/uvcache" UV_PYTHON_INSTALL_DIR="$work/python"
uv python install 3.12.13
uv venv --clear --managed-python --python 3.12.13 "$work/venv"
python="$work/venv/Scripts/python.exe"
[ -x "$python" ] || python="$work/venv/bin/python"
uv pip install --python "$python" --compile-bytecode aiortc==1.18.0 aioice==0.15.1 av==19.1.0 \
    cffi==2.1.1 cryptography==51.0.1 dnspython==2.9.2 google-crc32c==1.9.1 ifaddr==0.2.0 \
    pycparser==3.12 pyee==16.1.2 pylibsrtp==1.2.0 pyopenssl==26.5.1 typing-extensions==4.16.0
cp "$src/echo.py" "$work/echo.py"
echo "\"$python\" -I -OO \"$work/echo.py\" PORT" > "$work/run.txt"
