#!/bin/sh
# node-turn from npm, with a small script around it. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is 0.0.6 (the default), 0.0.4 or 0.0.2. Puts the folder node-turn@VERSION into ${BIN:-WORK/../../bin}.
# Needs Node.js and npm on the PATH. Nothing is compiled.
#
# This version does not read ChannelData from clients and leaves MESSAGE-INTEGRITY out of its ChannelBind answer,
# so of the work of the comparison it can only do `indication`.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
version=${2:-0.0.6}
case $version in
  0.0.6) pins=$here ;;
  0.0.4 | 0.0.2) pins=$here/versions/$version ;;
  *) echo "unknown version $version" >&2; exit 1 ;;
esac
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
bin=${BIN:-$work/../../bin}
mkdir -p "$bin"
out=$(cd "$bin" && pwd -W 2>/dev/null || pwd)/node-turn@$version

mkdir -p "$out"
cp "$pins/package.json" "$pins/package-lock.json" "$here/server.js" "$out/"
cd "$out"
npm ci --ignore-scripts --no-audit --no-fund --cache "$work/npm-cache"
du -sh node_modules
