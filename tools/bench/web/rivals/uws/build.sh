#!/bin/sh
# uWebSockets with uSockets on libuv (what it uses on Windows), without TLS and zlib, built with MSVC.
# Run from Git Bash: sh build.sh WORK [VERSION]. Needs git, uv and the Visual Studio C++ build tools.
# VERSION is that of uWebSockets, which brings the uSockets of its submodule. libuv is 1.53.0 for all of them.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin
mkdir -p "$out"
version=${2:-20.81.0}
case $version in
  20.81.0) uws=045bbc11ef4f3ec933c112579d3e8922302a798b usockets=86097c490263ab662d62e8e7b541390bdec7d149 ;;
  20.78.0) uws=7fd2be6fe2afe5af55e4c25b696801beeca1da52 usockets=86097c490263ab662d62e8e7b541390bdec7d149 ;;
  20.72.0) uws=70ad816e5ce2dc95c8de290379e4750262f55b91 usockets=182b7e4fe7211f98682772be3df89c71dc4884fa ;;
  *) echo "no pinned uWebSockets $version" >&2; exit 1 ;;
esac
rm -rf "$work/obj-$version"
mkdir -p "$work/obj-$version"

fetch() { # url commit dir
  [ -d "$3/.git" ] && return
  git init -q "$3"
  git -C "$3" config core.autocrlf false
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" checkout -q FETCH_HEAD
}
fetch https://github.com/uNetworking/uWebSockets "$uws" "$work/uws-$version"
fetch https://github.com/uNetworking/uSockets "$usockets" "$work/usockets-$version"
fetch https://github.com/libuv/libuv 840404ce8ba7cc0204be52389a6cfff9f2c90fb6 "$work/libuv" # v1.53.0

[ -x "$work/venv/Scripts/cmake.exe" ] || {
  uv venv -q "$work/venv"
  VIRTUAL_ENV="$work/venv" uv pip install -q cmake==4.2.1 ninja==1.13.0
}
vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')

cat > "$work/build.bat" <<BAT
@echo off
call "$vs\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1
set PATH=$(cygpath -w "$work/venv/Scripts");%PATH%
cmake -S "$work/libuv" -B "$work/libuv-build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DLIBUV_BUILD_SHARED=OFF ^
  -DBUILD_TESTING=OFF -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON -DCMAKE_POLICY_DEFAULT_CMP0069=NEW ^
  -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded || exit /b 1
cmake --build "$work/libuv-build" --target uv_a --parallel 4 || exit /b 1
cd /d "$work/obj-$version" || exit /b 1
set COMMON=/nologo /c /O2 /GL /MT /arch:AVX2 /Gy /Gw /DNDEBUG /DLIBUS_NO_SSL /DLIBUS_USE_LIBUV /DUWS_NO_ZLIB ^
  /DUWS_HTTPRESPONSE_NO_WRITEMARK /I"$work/usockets-$version/src" /I"$work/libuv/include" /I"$work/uws-$version/src"
cl %COMMON% "$work/usockets-$version/src/bsd.c" "$work/usockets-$version/src/context.c" "$work/usockets-$version/src/loop.c" ^
  "$work/usockets-$version/src/socket.c" "$work/usockets-$version/src/udp.c" "$work/usockets-$version/src/eventing/libuv.c" || exit /b 1
cl %COMMON% /std:c++20 /EHsc "$here/server.cpp" || exit /b 1
link /nologo /LTCG /OPT:REF /OPT:ICF /OUT:"$out/uws@$version.exe" *.obj "$work/libuv-build/libuv.lib" ws2_32.lib advapi32.lib ^
  iphlpapi.lib psapi.lib shell32.lib user32.lib userenv.lib dbghelp.lib ole32.lib synchronization.lib || exit /b 1
BAT
cmd //c "$(cygpath -w "$work/build.bat")"
rm -rf "$work/obj-$version" "$work/libuv-build" "$work/uws-$version" "$work/usockets-$version" "$work/libuv" "$work/venv"
ls -l "$out/uws@$version.exe"
