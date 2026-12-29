#!/bin/sh
# coturn 4.19.2 for Windows with MSVC and vcpkg. Run from Git Bash: sh build.sh WORK
# Needs git, uv and the Visual Studio C++ build tools.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
real=$(cd "$1" && pwd -W)
out=$(cd "$real/../.." && pwd -W)/bin
# OpenSSL's build tree goes past the 260 characters of MAX_PATH below a deep folder, so WORK is
# mapped to a free drive letter for as long as the build runs.
for letter in Q R S T U V W; do
  if MSYS_NO_PATHCONV=1 subst $letter: "$(cygpath -w "$real")" >/dev/null 2>&1; then drive=$letter; break; fi
done
[ -n "${drive:-}" ] || { echo "no free drive letter" >&2; exit 1; }
trap 'cd /; MSYS_NO_PATHCONV=1 subst $drive: /d' EXIT
work=$drive:
coturn_commit=04fad0c85e0c03acc16dbd56ee0134c6a57b45a3 # tag docker/4.19.2-r0
vcpkg_commit=dd3097e305afa53f7b4312371f62058d2e665320 # the one coturn's CI uses

fetch() { # url commit dir
  [ -d "$3/.git" ] && return
  git init -q "$3"
  git -C "$3" config core.autocrlf false
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" checkout -q FETCH_HEAD
}
fetch https://github.com/coturn/coturn "$coturn_commit" "$work/src"
fetch https://github.com/microsoft/vcpkg "$vcpkg_commit" "$work/vcpkg"
git -C "$work/src" checkout -q -- .
git -C "$work/src" apply "$here/without-extras.patch"

[ -x "$work/venv/Scripts/cmake.exe" ] || {
  uv venv -q "$work/venv"
  VIRTUAL_ENV="$work/venv" uv pip install -q cmake ninja
}

export VCPKG_ROOT="$(cygpath -w "$work/vcpkg")"
export VCPKG_DOWNLOADS="$(cygpath -w "$work/downloads")"
export VCPKG_DEFAULT_BINARY_CACHE="$(cygpath -w "$work/cache")"
export VCPKG_MAX_CONCURRENCY=4 VCPKG_DISABLE_METRICS=1
mkdir -p "$work/downloads" "$work/cache"

vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')

cat > "$work/build.bat" <<BAT
@echo off
call "$vs\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1
set VCPKG_ROOT=$VCPKG_ROOT
if not exist "%VCPKG_ROOT%\\vcpkg.exe" call "%VCPKG_ROOT%\\bootstrap-vcpkg.bat" -disableMetrics || exit /b 1
"%VCPKG_ROOT%\\vcpkg.exe" install openssl libevent[core,openssl,thread] pthreads --classic ^
  --triplet=x64-turn --host-triplet=x64-turn --overlay-triplets="$here" || exit /b 1
set PATH=$(cygpath -w "$work/venv/Scripts");%PATH%
cmake -S "$work/src" -B "$work/build" -G Ninja ^
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON ^
  -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded ^
  "-DCMAKE_C_FLAGS=/DWIN32 /D_WINDOWS /arch:AVX2 /Gy /Gw" ^
  "-DCMAKE_EXE_LINKER_FLAGS=/OPT:REF /OPT:ICF" ^
  -DCMAKE_TOOLCHAIN_FILE="$work/vcpkg/scripts/buildsystems/vcpkg.cmake" ^
  -DVCPKG_TARGET_TRIPLET=x64-turn -DVCPKG_MANIFEST_MODE=OFF ^
  -DWITH_MYSQL=OFF -DCMAKE_DISABLE_FIND_PACKAGE_SQLite=ON ^
  -DCMAKE_DISABLE_FIND_PACKAGE_PostgreSQL=ON -DCMAKE_DISABLE_FIND_PACKAGE_mongoc-1.0=ON ^
  -DCMAKE_DISABLE_FIND_PACKAGE_MicroHTTPD=ON || exit /b 1
cmake --build "$work/build" --target turnserver turnutils_uclient turnutils_peer --parallel 4 || exit /b 1
BAT
cmd //c "$(cygpath -w "$work/build.bat")"

mkdir -p "$out"
cp "$work/build/bin/turnserver.exe" "$out/coturn.exe"
cp "$work/build/bin/turnutils_uclient.exe" "$work/build/bin/turnutils_peer.exe" "$real/"
ls -l "$out/coturn.exe"
