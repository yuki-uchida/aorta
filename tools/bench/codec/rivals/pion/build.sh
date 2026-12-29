#!/bin/sh
# pion/opus with the Go on the PATH, or GO=path/to/go (tried with 1.27.5): sh build.sh WORK [0.2.0|0.1.0]
# The go.mod and go.sum of each version pin it.
DEFAULT=0.2.0
. "$(dirname "$0")/../common.sh"
[ -d "$here/v$version" ] || { echo "no pinned version $version" >&2; exit 2; }
mkdir -p "$work/src"
cp "$here/main.go" "$here/v$version/go.mod" "$here/v$version/go.sum" "$work/src/"
export GOPATH="$work/path" GOMODCACHE="$work/mod" GOCACHE="$work/cache" GOFLAGS=-modcacherw GOTOOLCHAIN=local CGO_ENABLED=0
(cd "$work/src" && "${GO:-go}" build -trimpath -ldflags="-s -w" -o "$bin/pion@$version.exe" .)
ls -l "$bin/pion@$version.exe"
