#!/bin/sh
# node-turn 0.0.6 from npm, with a small script around it. Run from Git Bash: sh build.sh WORK
# Needs Node.js and npm on the PATH. Nothing is compiled.
#
# This version does not read ChannelData from clients and leaves MESSAGE-INTEGRITY out of its ChannelBind answer,
# so of the work of the comparison it can only do `indication`.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin/node-turn

mkdir -p "$out"
cp "$here/package.json" "$here/package-lock.json" "$here/server.js" "$out/"
cd "$out"
npm ci --ignore-scripts --no-audit --no-fund --cache "$work/npm-cache"
du -sh node_modules
