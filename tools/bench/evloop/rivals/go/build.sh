#!/bin/sh
# Go echo server. Run from Git Bash: sh build.sh WORK [VERSION]
# Downloads that Go into the work folder, unless GO names a go.exe of that version.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-1.27.5}
mkdir -p "$1" "$1/../../bin"
work=$(cd "$1" && pwd -W)
bin=$(cd "$1/../../bin" && pwd -W)
export GOTOOLCHAIN=local GOTELEMETRY=off CGO_ENABLED=0
if [ -z "${GO:-}" ] || [ "$("$GO" env GOVERSION | tr -d '\r')" != "go$version" ]; then
  GO="$work/$version/go/bin/go.exe"
  [ -x "$GO" ] || {
    mkdir -p "$work/$version" "$work/download-$version"
    curl -sSfL -o "$work/download-$version/go.zip" "https://go.dev/dl/go$version.windows-amd64.zip"
    unzip -q "$work/download-$version/go.zip" -d "$work/$version"
  }
fi
export GOCACHE="$(cygpath -w "$work/cache")" GOPATH="$(cygpath -w "$work/path")"
[ "$("$GO" env GOVERSION | tr -d '\r')" = "go$version" ] || { echo "need go$version" >&2; exit 1; }
"$GO" -C "$here" build -trimpath -ldflags "-s -w" -o "$bin/go@$version.exe" .
# The program is in bin, and the toolchain and its cache are large.
rm -rf "$work/cache" "$work/path" "$work/$version" "$work/download-$version"
