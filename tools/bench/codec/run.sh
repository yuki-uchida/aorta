#!/bin/sh
# The whole codec benchmark with one command: sh tools/bench/codec/run.sh [ROUNDS]
# Set BENCH_WORK to the folder for downloads, builds and results (default tools/bench/work, which git ignores).
# Ends with results/{trials,quality}.jsonl and results/report.md in BENCH_WORK/codec.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
rounds=${1:-5}
export BENCH_WORK=${BENCH_WORK:-$(dirname "$here")/work}
export BENCH_PYTHON=${BENCH_PYTHON:-$(uv python find 3.12)}
work=$BENCH_WORK/codec
mkdir -p "$work/data" "$work/results"

sh "$here/build.sh" "$work"
[ -f "$work/data/speech48.wav" ] ||
  powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$here/speak.ps1")" "$(cygpath -w "$work/data")"
node "$here/data.mjs"
rm -f "$work/results/trials.jsonl" "$work/results/quality.jsonl"
node "$here/quality.mjs" "$work/results/quality.jsonl"
node "$here/bench.mjs" "$work/results/trials.jsonl" all "$rounds"
node "$here/report.mjs" "$work/results/trials.jsonl" "$work/results/quality.jsonl" > "$work/results/report.md"
echo "$work/results/report.md"
