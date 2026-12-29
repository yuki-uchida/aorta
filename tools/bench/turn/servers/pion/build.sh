#!/bin/sh
# pion/turn v5.1.5 in its simple server. Run from Git Bash: sh build.sh WORK
# Needs a Go 1.21 or newer (GO=path to it, else `go`), which fetches the toolchain that go.mod names.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin
go=${GO:-go}

export GOPATH="$work/gopath" GOCACHE="$work/gocache" GOMODCACHE="$work/gomod" GOFLAGS=-modcacherw
export GOTOOLCHAIN=go1.27.5 GOOS=windows GOARCH=amd64 GOAMD64=v3 CGO_ENABLED=0
mkdir -p "$out"
cd "$here"
"$go" build -p "${JOBS:-4}" -trimpath -ldflags "-s -w" -o "$out/pion.exe" .
ls -l "$out/pion.exe"
