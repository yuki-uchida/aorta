#!/bin/sh
# libjuice (the library violet is built on) with a minimal host program, for Windows with MSVC.
# Run from Git Bash: sh build.sh WORK [VERSION], VERSION 1.7.6 (the default), 1.7.2 or 1.5.9. Puts
# violet@VERSION.exe (speed) and violet_small@VERSION.exe (size) into ${BIN:-WORK/../../bin}.
# find-allocation.patch is NOT applied: it shows the fix for a lookup bug of libjuice that makes some
# requests fail with error 437 once allocations have been deleted.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
version=${2:-1.7.6}
case $version in
  1.7.6) commit=9924b454794e00237192c799b7d07d9c7b00af2e ;; # tag v1.7.6
  1.7.2) commit=3c40a3545b6b1b62c7adee7f8f2bd58aa290afd6 ;; # tag v1.7.2
  1.5.9) commit=8d1a99a0683a811876c03a73ff764a92774027ad ;; # tag v1.5.9
  *) echo "unknown version $version" >&2; exit 1 ;;
esac
mkdir -p "$1"
work=$(cd "$1" && pwd -W)
out=${BIN:-$work/../../bin}
mkdir -p "$out"
out=$(cd "$out" && pwd -W)
src=$work/libjuice-$version

if [ ! -d "$src/.git" ]; then
  git init -q "$src"
  git -C "$src" config core.autocrlf false
  git -C "$src" fetch -q --depth 1 https://github.com/paullouisageneau/libjuice "$commit"
  git -C "$src" checkout -q FETCH_HEAD
fi

vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')
obj=$work/obj-$version
mkdir -p "$obj/speed" "$obj/size"

flags="/nologo /std:c11 /arch:AVX2 /MT /GL /Gy /Gw /DNDEBUG /DRELEASE=1 /DJUICE_STATIC /DUSE_NETTLE=0 /DWIN32_LEAN_AND_MEAN /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS"
inc="/I\"$src/include\" /I\"$src/include/juice\" /I\"$src/src\""
link="/link /LTCG /OPT:REF /OPT:ICF ws2_32.lib bcrypt.lib iphlpapi.lib advapi32.lib"

cat > "$work/build.bat" <<BAT
@echo off
call "$vs\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1
cl $flags /O2 $inc /Fo"$obj/speed/" /Fe"$out/violet@$version.exe" "$here/main.c" "$src/src/*.c" $link || exit /b 1
cl $flags /O1 $inc /Fo"$obj/size/" /Fe"$out/violet_small@$version.exe" "$here/main.c" "$src/src/*.c" $link || exit /b 1
BAT
cmd //c "$(cygpath -w "$work/build.bat")"
ls -l "$out/violet@$version.exe" "$out/violet_small@$version.exe"
