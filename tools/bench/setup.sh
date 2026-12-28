#!/bin/sh
# Downloads the other frameworks into tools/bench/work, or into BENCH_WORK, records the callers and builds our side.
# Usage, in Git Bash on Windows, with blood, uv and node on the PATH: sh tools/bench/setup.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd -W)
ten=0.11.77
livekit_server=1.14.1

work=${BENCH_WORK:-$here/work}
mkdir -p "$work/pipecat" "$work/livekit" "$work/ten" "$work/sound"
cd "$work"
work=$(pwd -W)
export BENCH_WORK="$work"

environment() {
    folder=$1 python=$2
    shift 2
    [ -d "$folder/.venv" ] || uv venv --quiet --managed-python --python "$python" "$folder/.venv"
    uv pip install --quiet --python "$folder/.venv/Scripts/python.exe" "$@"
}
environment pipecat 3.12 "pipecat-ai[webrtc,websocket,silero,openai,runner]==1.19.0"
environment livekit 3.12 "livekit-agents[openai,silero]==1.9.7" livekit-api
environment ten 3.10 aiofiles "httpx[http2]" namedthreads "numpy>=1.24" openai opentelemetry-api pillow "pydantic>=2" \
    "requests[socks]" typing-extensions "websockets>=12" ten-vad==1.0.6.10 certifi

if [ ! -f livekit/livekit-server.exe ]; then
    curl -fsSL -o livekit/server.zip \
        "https://github.com/livekit/livekit/releases/download/v$livekit_server/livekit_${livekit_server}_windows_amd64.zip"
    unzip -qo livekit/server.zip livekit-server.exe -d livekit
fi

if [ ! -d ten/app ]; then
    release=https://github.com/TEN-framework/ten-framework/releases/download/$ten
    for part in ten_packages tman; do
        curl -fsSL -o "ten/$part.zip" "$release/$part-win-release-x64.zip"
        unzip -qo "ten/$part.zip" -d "ten/$part"
    done
    [ -d ten/src ] || git clone --quiet --depth 1 --filter=blob:none --sparse --branch "$ten" \
        https://github.com/TEN-framework/ten-framework.git ten/src
    git -C ten/src sparse-checkout set ai_agents/agents/examples/websocket-example ai_agents/agents/ten_packages

    # The detector takes 16 ms of each 20 ms that arrive, and falls behind for as long as the call lasts. Let it take all.
    detector=ten/src/ai_agents/agents/ten_packages/extension/ten_vad_python/extension.py
    sed -i -e '/if len(self.audio_buffer) < self.hop_size/,/_check_state_transition(ten_env)$/ {
        s/^\( *\)if len(self.audio_buffer) </\1while len(self.audio_buffer) >=/
        t
        /^ *return$/d
        s/^\( *[^ ]\)/    \1/
    }' "$detector"
    grep -q 'while len(self.audio_buffer) >= self.hop_size' "$detector"

    rm -rf ten/new_app
    cp -r ten/ten_packages/default_app_python ten/new_app
    cp "$here/agents/ten/manifest.json" ten/new_app/
    (cd ten/new_app && ../tman/ten_manager/bin/tman.exe -y install)
    cp -r ten/src/ai_agents/agents/examples/websocket-example/tenapp/ten_packages/extension/main_python \
        "$here/agents/ten/bench_stt" ten/new_app/ten_packages/extension/
    # TEN is built with MinGW, whose libraries come with Git.
    cp /mingw64/bin/libgcc_s_seh-1.dll /mingw64/bin/libstdc++-6.dll /mingw64/bin/libwinpthread-1.dll \
        ten/new_app/ten_packages/system/ten_runtime/lib/
    mv ten/new_app ten/app
fi

powershell -NoProfile -ExecutionPolicy Bypass -File "$here/sound/speak.ps1" "$work/sound"
node "$here/sound/microphone.mjs"
pipecat/.venv/Scripts/python.exe "$here/sound/packets.py" "$work/sound"

cd "$here/../.."
blood build apps/studio --release -o "$work/studio.exe"
blood build tools/bench/caller --release -o "$work/caller.exe"
