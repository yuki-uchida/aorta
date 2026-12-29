#!/bin/sh
# coturn for Windows with MSVC and vcpkg. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is 4.19.2 (the default), 4.14.0 or 4.7.0. Puts coturn@VERSION.exe and its configuration
# coturn@VERSION.conf into ${BIN:-WORK/../../bin}.
# Needs git, uv and the Visual Studio C++ build tools.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
version=${2:-4.19.2}
case $version in
  4.19.2) coturn_commit=04fad0c85e0c03acc16dbd56ee0134c6a57b45a3 conf=$here/coturn.conf ;; # tag docker/4.19.2-r0
  4.14.0) coturn_commit=8cd19518d31a70f340185b6bbd629b28947148aa conf=$here/coturn.conf ;; # tag 4.14.0
  4.7.0) coturn_commit=678996a52954ddc7a44afd9f72f5b5c647e41083 conf=$here/versions/4.7.0/coturn.conf ;; # tag 4.7.0
  *) echo "unknown version $version" >&2; exit 1 ;;
esac
mkdir -p "$1"
real=$(cd "$1" && pwd -W)
out=${BIN:-$real/../../bin}
mkdir -p "$out"
out=$(cd "$out" && pwd -W)
# OpenSSL's build tree goes past the 260 characters of MAX_PATH below a deep folder, so WORK is
# mapped to a free drive letter for as long as the build runs.
for letter in Q R S T U V W; do
  if MSYS_NO_PATHCONV=1 subst $letter: "$(cygpath -w "$real")" >/dev/null 2>&1; then drive=$letter; break; fi
done
[ -n "${drive:-}" ] || { echo "no free drive letter" >&2; exit 1; }
trap 'cd /; MSYS_NO_PATHCONV=1 subst $drive: /d' EXIT
work=$drive:
vcpkg_commit=dd3097e305afa53f7b4312371f62058d2e665320 # the one coturn's CI uses

fetch() { # url commit dir
  [ -d "$3/.git" ] && return
  git init -q "$3"
  git -C "$3" config core.autocrlf false
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" checkout -q FETCH_HEAD
}
fetch https://github.com/coturn/coturn "$coturn_commit" "$work/src-$version"
fetch https://github.com/microsoft/vcpkg "$vcpkg_commit" "$work/vcpkg"
git -C "$work/src-$version" checkout -q -- .
patch=$here/without-extras.patch
[ ! -f "$here/versions/$version/without-extras.patch" ] || patch=$here/versions/$version/without-extras.patch
git -C "$work/src-$version" apply "$patch"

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
cmake -S "$work/src-$version" -B "$work/build-$version" -G Ninja ^
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON ^
  -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded ^
  "-DCMAKE_C_FLAGS=/DWIN32 /D_WINDOWS /arch:AVX2 /Gy /Gw" ^
  "-DCMAKE_EXE_LINKER_FLAGS=/OPT:REF /OPT:ICF" ^
  -DCMAKE_TOOLCHAIN_FILE="$work/vcpkg/scripts/buildsystems/vcpkg.cmake" ^
  -DVCPKG_TARGET_TRIPLET=x64-turn -DVCPKG_MANIFEST_MODE=OFF ^
  -DWITH_MYSQL=OFF -DCMAKE_DISABLE_FIND_PACKAGE_SQLite=ON ^
  -DCMAKE_DISABLE_FIND_PACKAGE_PostgreSQL=ON -DCMAKE_DISABLE_FIND_PACKAGE_mongoc-1.0=ON ^
  -DCMAKE_DISABLE_FIND_PACKAGE_MicroHTTPD=ON || exit /b 1
cmake --build "$work/build-$version" --target turnserver turnutils_uclient turnutils_peer --parallel 4 || exit /b 1
BAT
cmd //c "$(cygpath -w "$work/build.bat")"

cp "$work/build-$version/bin/turnserver.exe" "$out/coturn@$version.exe"
cp "$conf" "$out/coturn@$version.conf"
ls -l "$out/coturn@$version.exe"
