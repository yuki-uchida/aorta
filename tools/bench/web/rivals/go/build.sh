#!/bin/sh
# Go net/http with github.com/coder/websocket 1.8.15 (the last that Go 1.24 can build). Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is that of Go. Its portable archive is fetched from go.dev and checked against its SHA-256.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin
version=${2:-1.27.5}
case $version in
  1.27.5) sha=d32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847 ;;
  1.26.0) sha=9bbe0fc64236b2b51f6255c05c4232532b8ecc0e6d2e00950bd3021d8a4d07d4 ;;
  1.24.0) sha=96b7280979205813759ee6947be7e3bb497da85c482711116c00522e3bb41ff1 ;;
  *) echo "no pinned Go $version" >&2; exit 1 ;;
esac
tool="$work/toolchain-$version"
if [ ! -x "$tool/go/bin/go.exe" ]; then
  rm -rf "$work/download-$version" "$tool"
  mkdir -p "$work/download-$version" "$tool"
  zip="$work/download-$version/go.zip"
  curl -sfL "https://go.dev/dl/go$version.windows-amd64.zip" -o "$zip"
  echo "$sha *$zip" | sha256sum -c --quiet
  unzip -q "$zip" -d "$tool"
  rm "$zip"
fi
mkdir -p "$out"
cd "$here"
GOROOT="$tool/go" GOPATH="$work/path" GOCACHE="$work/cache" GOFLAGS=-mod=readonly GOTOOLCHAIN=local CGO_ENABLED=0 \
  "$tool/go/bin/go.exe" build -trimpath -ldflags "-s -w" -o "$out/go@$version.exe" .
# Go keeps its modules read-only.
chmod -R u+w "$work"
rm -rf "$tool" "$work/path" "$work/cache" "$work/download-$version"
ls -l "$out/go@$version.exe"
