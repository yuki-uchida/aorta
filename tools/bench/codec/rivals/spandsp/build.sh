#!/bin/sh
# The G.722 of spandsp: sh build.sh WORK [3.1.2|3.1.0]. LGPL-2.1: built here, never copied into the repository.
DEFAULT=3.1.2
. "$(dirname "$0")/../common.sh"
[ -d "$work/src/.git" ] || {
  git init -q "$work/src"
  git -C "$work/src" config core.autocrlf false
  git -C "$work/src" fetch -q --depth 1 https://github.com/freeswitch/spandsp "refs/tags/v$version"
  git -C "$work/src" checkout -q FETCH_HEAD
}
case $version in
  3.1.2) commit=8a1ca58291c9d8bd2f5adf1f86f1e2d56f7b3b0d ;;
  3.1.0) commit=b2803253e6ce0834f944720de945fe08f6d4f3e9 ;;
  *) echo "no pinned version $version" >&2; exit 2 ;;
esac
# The pin is the tag itself: an annotated tag or the commit that it names.
[ "$(git -C "$work/src" rev-parse FETCH_HEAD)" = $commit ] || { echo "the tag v$version has moved" >&2; exit 1; }
# src\msvc\config.h is the configuration that spandsp ships for this compiler. The rest of the flags are what
# its MSVC project file would set: exports instead of imports, stdint.h before its headers, and __inline__.
msvc "cl $CL_FLAGS /arch:SSE2 /FIstdint.h /DHAVE_CONFIG_H /DLIBSPANDSP_EXPORTS /D__inline__=__inline /Isrc\\src\\msvc /Isrc\\src /Fespandsp.exe src\\src\\g722.c src\\src\\vector_int.c src\\src\\alloc.c \"$(cygpath -w "$here/main.c")\" $LINK_FLAGS"
cp "$work/spandsp.exe" "$bin/spandsp@$version.exe"
ls -l "$bin/spandsp@$version.exe"
