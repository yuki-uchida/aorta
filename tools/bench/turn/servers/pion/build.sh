#!/bin/sh
# pion/turn in its simple server. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is 5.1.5 (the default), 5.0.10 or 4.0.1. Puts pion@VERSION.exe into ${BIN:-WORK/../../bin}.
# Needs a Go 1.21 or newer (GO=path to it, else `go`), which fetches the toolchain that go.mod names.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
version=${2:-5.1.5}
case $version in
  5.1.5) pins=$here main=$here/main.go ;;
  5.0.10) pins=$here/versions/5.0.10 main=$here/main.go ;;
  # Version 4 has another import path and another AuthHandler.
  4.0.1) pins=$here/versions/4.0.1 main=$here/versions/4.0.1/main.go ;;
  *) echo "unknown version $version" >&2; exit 1 ;;
esac
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=${BIN:-$work/../../bin}
mkdir -p "$out"
out=$(cd "$out" && pwd -W 2>/dev/null || pwd)
go=${GO:-go}

export GOPATH="$work/gopath" GOCACHE="$work/gocache" GOMODCACHE="$work/gomod" GOFLAGS=-modcacherw
export GOTOOLCHAIN=go1.27.5 GOOS=windows GOARCH=amd64 GOAMD64=v3 CGO_ENABLED=0
# Built from a copy, so that every version has its own module folder.
src=$work/src-$version
rm -rf "$src" && mkdir -p "$src"
cp "$pins/go.mod" "$pins/go.sum" "$main" "$src/"
cd "$src"
"$go" build -p "${JOBS:-4}" -trimpath -ldflags "-s -w" -o "$out/pion@$version.exe" .
ls -l "$out/pion@$version.exe"
