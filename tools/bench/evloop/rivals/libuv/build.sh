#!/bin/sh
# libuv echo server. Run from Git Bash: sh build.sh WORK [VERSION]
# Needs git and the Visual Studio C++ build tools with their CMake and Ninja.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-1.53.0}
case $version in
  1.51.0) commit=5152db2cbfeb5582e9c27c5ea1dba2cd9e10759b ;;
  1.52.1) commit=1cfa32ff59c076ffb6ed735bbc8c18361558661f ;;
  1.53.0) commit=840404ce8ba7cc0204be52389a6cfff9f2c90fb6 ;;
  *) echo "no commit pinned for $version" >&2; exit 2 ;;
esac
mkdir -p "$1" "$1/../../bin"
work=$(cd "$1" && pwd -W)
bin=$(cd "$1/../../bin" && pwd -W)

[ -f "$work/src/CMakeLists.txt" ] || {
  git init -q "$work/src"
  git -C "$work/src" config core.autocrlf false
  git -C "$work/src" fetch -q --depth 1 https://github.com/libuv/libuv "$commit"
  git -C "$work/src" checkout -q FETCH_HEAD
}
vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')

build() { # name type
  cat > "$work/$1.bat" <<BAT
@echo off
call "$vs\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1
cmake -S "$here" -B "$work/$1" -G Ninja -DCMAKE_BUILD_TYPE=$2 -DLIBUV_SOURCE="$work/src" ^
  -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded ^
  -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON "-DCMAKE_EXE_LINKER_FLAGS=/OPT:REF /OPT:ICF" || exit /b 1
cmake --build "$work/$1" || exit /b 1
BAT
  MSYS_NO_PATHCONV=1 cmd /c "$(cygpath -w "$work/$1.bat")"
}
build release Release
build small MinSizeRel
cp "$work/release/echo.exe" "$bin/libuv@$version.exe"
cp "$work/small/echo.exe" "$bin/libuv_small@$version.exe"
# The programs are in bin, and the trees they came from are large.
rm -rf "$work/release" "$work/small" "$work/src"
