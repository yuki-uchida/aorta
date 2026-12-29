#!/bin/sh
# Node's http with ws 8.23.4 and bufferutil 4.1.0. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is that of Node. Its portable archive is fetched from nodejs.org and checked against its SHA-256; only
# node.exe is kept. The npm on the PATH fetches the two packages. Nothing is compiled.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
version=${2:-26.15.1}
case $version in
  26.15.1) sha=d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e ;;
  24.18.0) sha=0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821 ;;
  22.12.0) sha=2b8f2256382f97ad51e29ff71f702961af466c4616393f767455501e6aece9b8 ;;
  *) echo "no pinned Node $version" >&2; exit 1 ;;
esac
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin/node@$version
mkdir -p "$out"
if [ ! -x "$out/node.exe" ]; then
  rm -rf "$work/download-$version"
  mkdir -p "$work/download-$version/unpacked"
  zip="$work/download-$version/node.zip"
  curl -sfL "https://nodejs.org/dist/v$version/node-v$version-win-x64.zip" -o "$zip"
  echo "$sha *$zip" | sha256sum -c --quiet
  unzip -q "$zip" "node-v$version-win-x64/node.exe" -d "$work/download-$version/unpacked"
  mv "$work/download-$version/unpacked/node-v$version-win-x64/node.exe" "$out/node.exe"
  rm -rf "$work/download-$version"
fi
cp "$here/package.json" "$here/package-lock.json" "$here/server.js" "$out/"
cd "$out"
npm ci --ignore-scripts --no-audit --no-fund --cache "$work/npm-cache" >/dev/null
rm -rf "$work/npm-cache"
du -sh node_modules
