#!/bin/sh
# The portable Node that runs echo.mjs, as node.exe in bin/node@VERSION. Run from Git Bash: sh build.sh WORK [VERSION]
set -eu
version=${2:-26.15.1}
mkdir -p "$1" "$1/../../bin"
work=$(cd "$1" && pwd -W)
bin=$(cd "$1/../../bin" && pwd -W)
name="node-v$version-win-x64"
out="$bin/node@$version"
mkdir -p "$out" "$work/$version"
curl -sSfL -o "$work/$version/$name.zip" "https://nodejs.org/dist/v$version/$name.zip"
curl -sSfL "https://nodejs.org/dist/v$version/SHASUMS256.txt" | grep " $name.zip\$" | (cd "$work/$version" && sha256sum -c --quiet)
unzip -q -o "$work/$version/$name.zip" "$name/node.exe" -d "$work/$version"
mv "$work/$version/$name/node.exe" "$out/node.exe"
rm -rf "$work/$version"
