#!/bin/sh
# sh build.sh WORK: builds the Pion echo into WORK/../../bin/pion(.exe). Needs Go (or GO=path/to/go).
set -eu
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && work=$(cd "$1" && pwd)
bin=$work/../../bin
mkdir -p "$bin" "$work/src"
cp "$src"/main.go "$src"/go.mod "$work/src/"
[ -f "$src/go.sum" ] && cp "$src/go.sum" "$work/src/"
if command -v cygpath >/dev/null; then work=$(cygpath -m "$work"); bin=$work/../../bin; fi
export GOPATH="$work/gopath" GOCACHE="$work/gocache" GOTOOLCHAIN=local CGO_ENABLED=0 GOAMD64=v3 GOFLAGS=-modcacherw
cd "$work/src"
go=${GO:-go}
"$go" get github.com/pion/webrtc/v4@v4.2.32
"$go" mod tidy
"$go" build -p 4 -trimpath -ldflags="-s -w" -o "$bin/pion$("$go" env GOEXE)" .
