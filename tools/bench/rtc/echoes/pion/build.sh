#!/bin/sh
# sh build.sh WORK [VERSION]: builds the Pion echo on one release of pion/webrtc into BIN/pion@VERSION.exe,
# BIN being WORK/../../bin unless set. Needs Go (or GO=path/to/go).
set -eu
NEWEST=4.2.32
version=${2:-$NEWEST}
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
BIN=${BIN:-$work/../../bin}
mkdir -p "$BIN" "$work/src-$version"
BIN=$(cd "$BIN" && pwd)
# The modules of the newest release are at the top, those of the others in versions/.
lock=$src
[ "$version" = "$NEWEST" ] || lock=$src/versions/$version
cp "$src/main.go" "$lock/go.mod" "$lock/go.sum" "$work/src-$version/"
if command -v cygpath >/dev/null; then work=$(cygpath -m "$work"); BIN=$(cygpath -m "$BIN"); fi
export GOPATH="$work/gopath" GOCACHE="$work/gocache" GOTOOLCHAIN=local CGO_ENABLED=0 GOAMD64=v3 GOFLAGS=-modcacherw
cd "$work/src-$version"
go=${GO:-go}
"$go" build -p 4 -mod=readonly -trimpath -ldflags="-s -w" -o "$BIN/pion@$version$("$go" env GOEXE)" .
