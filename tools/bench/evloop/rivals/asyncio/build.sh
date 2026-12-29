#!/bin/sh
# The portable Python that runs echo.py, in bin/asyncio@VERSION. Run from Git Bash: sh build.sh WORK [VERSION]
set -eu
version=${2:-3.15.3}
case $version in
  3.13.1) release=20241205 ;;
  3.15.3) release=20261215 ;;
  *) echo "no release pinned for $version" >&2; exit 2 ;;
esac
mkdir -p "$1" "$1/../../bin"
work=$(cd "$1" && pwd -W)
bin=$(cd "$1/../../bin" && pwd -W)
out="$bin/asyncio@$version"
mkdir -p "$out" "$work/$version"
file="cpython-$version+$release-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
curl -sSfL -o "$work/$version/python.tar.gz" "https://github.com/astral-sh/python-build-standalone/releases/download/$release/$file"
tar -xzf "$(cygpath -u "$work/$version/python.tar.gz")" -C "$(cygpath -u "$out")"
rm -rf "$work/$version"
