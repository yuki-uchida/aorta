#!/bin/sh
# sh build.sh WORK [VERSION]: installs one release of werift into BIN/werift@VERSION, BIN being
# WORK/../../bin unless set. Needs Node 24 and npm.
set -eu
NEWEST=0.29.4
version=${2:-$NEWEST}
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
BIN=${BIN:-$work/../../bin}
mkdir -p "$BIN/werift@$version" && files=$(cd "$BIN/werift@$version" && pwd)
# The lock file of the newest release is at the top, those of the others in versions/.
lock=$src
[ "$version" = "$NEWEST" ] || lock=$src/versions/$version
cp "$src/echo.mjs" "$lock/package.json" "$lock/package-lock.json" "$files/"
cache=$work/npmcache
if command -v cygpath >/dev/null; then cache=$(cygpath -m "$cache"); fi
cd "$files"
npm ci --omit=dev --cache "$cache" --no-audit --no-fund
# Before 0.29 werift asks Google's STUN server when it is given none, and only a change of its source stops that
# (0.29 has iceUseDefaultStunServer). This benchmark must send to nobody else.
if [ "$version" != "$NEWEST" ]; then
  sed -i 's/this\.stunServer = validateAddress(stunServer) ?? \[/this.stunServer = validateAddress(stunServer); void [/' node_modules/werift/lib/index.mjs
  grep -q 'this.stunServer = validateAddress(stunServer); void \[' node_modules/werift/lib/index.mjs
fi
