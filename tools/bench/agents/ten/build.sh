#!/bin/sh
# sh build.sh WORK [VERSION]: TEN Framework into WORK/../../bin/ten@VERSION: the app with the runtime of that release, the
# extensions of its source, and Python 3.10 with the packages that there were on the day of its release. Needs uv, node, git,
# curl, unzip and the MinGW libraries that come with Git.
set -eu
src=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-0.11.77}
# TEN's package manager and its Python base library for extensions, which are the same for every version.
tman=0.11.77
ai_base=0.7.67
until=$(node -p "require('$src/about.json').releases['$version'].date")
mkdir -p "$1"
work=$(cd "$1" && pwd -W)
mkdir -p "$work/../../bin"
out=$(cd "$work/../../bin" && pwd -W)/ten@$version
release=https://github.com/TEN-framework/ten-framework/releases/download

fetch() { # FOLDER ZIP URL
    mkdir -p "$1"
    curl -fsSL -o "$1/$2" "$3"
    unzip -qo "$1/$2" -d "$1"
    rm "$1/$2"
}
[ -d "$work/tman" ] || fetch "$work/tman" tman.zip "$release/$tman/tman-win-release-x64.zip"
rm -rf "$work/template" "$out"
mkdir -p "$out"
fetch "$work/template" ten_packages.zip "$release/$version/ten_packages-win-release-x64.zip"

git clone --quiet --depth 1 --filter=blob:none --sparse --branch "$version" \
    https://github.com/TEN-framework/ten-framework.git "$out/src"
git -C "$out/src" sparse-checkout set ai_agents/agents/examples/websocket-example ai_agents/agents/ten_packages

# The detector takes 16 ms of each 20 ms that arrive, and falls behind for as long as the call lasts. Let it take all.
detector=$out/src/ai_agents/agents/ten_packages/extension/ten_vad_python/extension.py
sed -i -e '/if len(self.audio_buffer) < self.hop_size/,/_check_state_transition(ten_env)$/ {
    s/^\( *\)if len(self.audio_buffer) </\1while len(self.audio_buffer) >=/
    t
    /^ *return$/d
    s/^\( *[^ ]\)/    \1/
}' "$detector"
grep -q 'while len(self.audio_buffer) >= self.hop_size' "$detector"

# The release's own packages, put where TEN's package manager would install them. It can't resolve an old runtime.
cp -r "$work/template/default_app_python" "$out/app"
packages=$out/app/ten_packages
mkdir -p "$packages/system" "$packages/addon_loader" "$packages/extension"
cp -r "$work/template/ten_runtime" "$work/template/ten_runtime_python" "$packages/system/"
cp -r "$work/template/python_addon_loader" "$packages/addon_loader/"
(cd "$packages/system" && "$work/tman/ten_manager/bin/tman.exe" -y fetch system "ten_ai_base@=$ai_base" --output-dir .)
sed "s/VERSION/$version/g" "$src/manifest.json" > "$out/app/manifest.json"
extensions=$out/src/ai_agents/agents/ten_packages/extension
cp -r "$extensions/websocket_server" "$extensions/ten_vad_python" "$extensions/openai_llm2_python" \
    "$extensions/openai_tts2_python" "$src/bench_stt" \
    "$out/src/ai_agents/agents/examples/websocket-example/tenapp/ten_packages/extension/main_python" "$packages/extension/"
# The assistant tells the extension that it talks through to drop its sound. In the example that is the one for Agora's calls.
control=$packages/extension/main_python/extension.py
sed -i 's/_send_cmd(self.ten_env, "flush", "agora_rtc")/_send_cmd(self.ten_env, "flush", "websocket_server")/' "$control"
grep -q '"flush", "websocket_server"' "$control"
# That one passes commands on to the page, but asks them for their content by a name that they don't have.
pages=$packages/extension/websocket_server/extension.py
sed -i 's/cmd_json = cmd\.to_json()/cmd_json, _ = cmd.get_property_to_json(None)/' "$pages"
grep -q 'cmd_json, _ = cmd.get_property_to_json(None)' "$pages"
# TEN is built with MinGW, whose libraries come with Git.
cp /mingw64/bin/libgcc_s_seh-1.dll /mingw64/bin/libstdc++-6.dll /mingw64/bin/libwinpthread-1.dll "$packages/system/ten_runtime/lib/"
rm -rf "$work/template" "$out/src"
# Older releases have the Python module only under its library's name.
module=$packages/system/ten_runtime_python/lib
[ -f "$module/libten_runtime_python.pyd" ] || cp "$module/ten_runtime_python.dll" "$module/libten_runtime_python.pyd"

uv venv --clear --quiet --managed-python --python 3.10 "$out/venv"
python=$out/venv/Scripts/python.exe
uv pip install --quiet --python "$python" --exclude-newer "${until}T23:59:59Z" aiofiles "httpx[http2]" namedthreads \
    "numpy>=1.24" openai opentelemetry-api pillow "pydantic>=2" "requests[socks]" typing-extensions "websockets>=12" certifi
# Its index has no dates for this one.
uv pip install --quiet --python "$python" --no-deps ten-vad==1.0.6.10
# Compiled for `python -O` now, so that the first start doesn't do it.
"$python" -I -O -m compileall -q -j 4 "$out/venv/Lib/site-packages" "$out/app" >/dev/null || true
