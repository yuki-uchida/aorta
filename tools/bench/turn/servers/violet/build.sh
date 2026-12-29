#!/bin/sh
# libjuice 1.7.6 (the library violet is built on) with a minimal host program, for Windows with MSVC.
# Run from Git Bash: sh build.sh WORK. Makes violet.exe (speed) and violet_small.exe (size).
# find-allocation.patch is NOT applied: it shows the fix for a lookup bug of libjuice that makes some
# requests fail with error 437 once allocations have been deleted.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W)
out=$(cd "$work/../.." && pwd -W)/bin
commit=9924b454794e00237192c799b7d07d9c7b00af2e # tag v1.7.6

if [ ! -d "$work/libjuice/.git" ]; then
  git init -q "$work/libjuice"
  git -C "$work/libjuice" config core.autocrlf false
  git -C "$work/libjuice" fetch -q --depth 1 https://github.com/paullouisageneau/libjuice "$commit"
  git -C "$work/libjuice" checkout -q FETCH_HEAD
fi

vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')
mkdir -p "$out" "$work/obj" "$work/obj_small"

flags="/nologo /std:c11 /arch:AVX2 /MT /GL /Gy /Gw /DNDEBUG /DRELEASE=1 /DJUICE_STATIC /DUSE_NETTLE=0 /DWIN32_LEAN_AND_MEAN /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS"
inc="/I\"$work/libjuice/include\" /I\"$work/libjuice/include/juice\" /I\"$work/libjuice/src\""
link="/link /LTCG /OPT:REF /OPT:ICF ws2_32.lib bcrypt.lib iphlpapi.lib advapi32.lib"

cat > "$work/build.bat" <<BAT
@echo off
call "$vs\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1
cl $flags /O2 $inc /Fo"$work/obj/" /Fe"$out/violet.exe" "$here/main.c" "$work/libjuice/src/*.c" $link || exit /b 1
cl $flags /O1 $inc /Fo"$work/obj_small/" /Fe"$out/violet_small.exe" "$here/main.c" "$work/libjuice/src/*.c" $link || exit /b 1
BAT
cmd //c "$(cygpath -w "$work/build.bat")"
ls -l "$out/violet.exe" "$out/violet_small.exe"
