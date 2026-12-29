#!/bin/sh
# sh build.sh WORK: installs werift into WORK and writes WORK/run.txt. Needs Node 24 and npm.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
cp "$src/echo.mjs" "$src/package.json" "$src/package-lock.json" "$work/"
cd "$work"
npm ci --omit=dev --cache ./npmcache --no-audit --no-fund
node=$(command -v node)
if command -v cygpath >/dev/null; then work=$(cygpath -m "$work"); node=$(cygpath -m "$node"); fi
echo "\"$node\" \"$work/echo.mjs\" PORT" > run.txt
