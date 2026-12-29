#!/bin/sh
# sh build.sh WORK [VERSION]: LiveKit Agents from PyPI with Python 3.12 into WORK/../../bin/livekit@VERSION, and next to it
# the LiveKit server that all versions use. Needs uv, node, curl and unzip.
# Each version gets the dependencies that there were on the day of its release.
set -eu
src=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-1.9.7}
server=1.14.1
until=$(node -p "require('$src/about.json').releases['$version'].date")
mkdir -p "$1"
work=$(cd "$1" && pwd -W)
mkdir -p "$work/../../bin"
bin=$(cd "$work/../../bin" && pwd -W)
out=$bin/livekit@$version

if [ ! -f "$bin/livekit-server.exe" ]; then
    rm -rf "$work/server"
    mkdir -p "$work/server"
    curl -fsSL -o "$work/server/server.zip" \
        "https://github.com/livekit/livekit/releases/download/v$server/livekit_${server}_windows_amd64.zip"
    unzip -qo "$work/server/server.zip" livekit-server.exe -d "$bin"
    rm -rf "$work/server"
fi

uv venv --clear --quiet --managed-python --python 3.12.13 "$out/venv"
python=$out/venv/Scripts/python.exe
uv pip install --quiet --python "$python" --exclude-newer "${until}T23:59:59Z" "livekit-agents[openai,silero]==$version" livekit-api
cp "$src"/agent.py "$src"/session.py "$out/"
if [ -d "$src/versions/$version" ]; then cp "$src/versions/$version"/*.py "$out/"; fi
# Compiled for `python -O` now, so that the first start doesn't do it.
"$python" -I -O -m compileall -q -j 4 "$out/venv/Lib/site-packages" "$out"/*.py >/dev/null || true
