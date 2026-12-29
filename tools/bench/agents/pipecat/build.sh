#!/bin/sh
# sh build.sh WORK [VERSION]: Pipecat from PyPI with Python 3.12 into WORK/../../bin/pipecat@VERSION. Needs uv and node.
# Each version gets the dependencies that there were on the day of its release.
set -eu
src=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-1.19.0}
until=$(node -p "require('$src/about.json').releases['$version'].date")
mkdir -p "$1"
work=$(cd "$1" && pwd -W)
mkdir -p "$work/../../bin"
out=$(cd "$work/../../bin" && pwd -W)/pipecat@$version

uv venv --clear --quiet --managed-python --python 3.12.13 "$out/venv"
python=$out/venv/Scripts/python.exe
uv pip install --quiet --python "$python" --exclude-newer "${until}T23:59:59Z" "pipecat-ai[webrtc,websocket,silero,openai,runner]==$version"
cp "$src"/bot.py "$src"/talk.py "$src"/raw.py "$out/"
if [ -d "$src/versions/$version" ]; then cp "$src/versions/$version"/*.py "$out/"; fi
# Old versions fetch this from the internet as they start.
if "$python" -I -c "import nltk" 2>/dev/null; then
    "$python" -I -c "import nltk, sys; assert nltk.download('punkt_tab', download_dir=sys.argv[1], quiet=True)" "$out/nltk_data"
fi
# Compiled for `python -O` now, so that the first start doesn't do it.
"$python" -I -O -m compileall -q -j 4 "$out/venv/Lib/site-packages" "$out"/*.py >/dev/null || true
