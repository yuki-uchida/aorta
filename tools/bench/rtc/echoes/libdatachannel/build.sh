#!/bin/sh
# Builds the libdatachannel echo from nothing: sh build.sh WORK
# Needs git, curl, uv, Visual Studio 2022 (or its Build Tools) and Git Bash.
# Makes WORK/out/libdatachannel.exe (speed: OpenSSL) and
# WORK/out/libdatachannel_small.exe (size: Mbed TLS) and copies them to ../../bin
# next to this folder.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd -W)
mkdir -p "$1"
WORK=$(cd "$1" && pwd -W)
BIN=${BIN:-$HERE/../../bin}

DATACHANNEL=v0.25.0
VCPKG=2026.10.16
MBEDTLS=3.6.8

# The compiler cannot open paths beyond 260 characters, and OpenSSL and
# libdatachannel nest deeply: work through a drive letter, removed on exit.
for letter in W V U T S R Q P; do
  if cmd //c subst $letter: "$(cygpath -w "$WORK")" >/dev/null; then break; fi
done
trap 'cd /; cmd //c subst $letter: //d >/dev/null' EXIT
WORK=$letter:
cd "$WORK/"

# The environment of the Microsoft compiler.
VSWHERE="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
VS=$("$VSWHERE" -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 \
  -property installationPath | tr -d '\r')
printf '@call "%s\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul\r\n@set\r\n' "$VS" >vcvars.bat
cmd //c "$(cygpath -w "$WORK/vcvars.bat")" | tr -d '\r' >vcvars.env
while IFS='=' read -r name value; do
  case $name in
    INCLUDE | LIB | LIBPATH) export "$name=$value" ;;
    Path | PATH) PATH="$(cygpath -u -p "$value"):$PATH" ;;
  esac
done <vcvars.env

if [ ! -d venv ]; then
  uv venv venv
  VIRTUAL_ENV="$WORK/venv" uv pip install cmake==4.5.2 ninja==1.13.2
fi
PATH="$(cd venv/Scripts && pwd):$PATH"

if [ ! -d src ]; then
  git clone --depth 1 --branch $DATACHANNEL --recurse-submodules --shallow-submodules \
    https://github.com/paullouisageneau/libdatachannel src
fi

# OpenSSL, static, release only, with vcpkg keeping all its files in WORK.
export VCPKG_ROOT="$WORK/vcpkg" VCPKG_DOWNLOADS="$WORK/vcpkg-downloads" \
  X_VCPKG_REGISTRIES_CACHE="$WORK/vcpkg-registries" VCPKG_BINARY_SOURCES=clear \
  VCPKG_DISABLE_METRICS=1 VCPKG_MAX_CONCURRENCY=4
mkdir -p vcpkg-downloads vcpkg-registries triplets
if [ ! -x vcpkg/vcpkg.exe ]; then
  [ -d vcpkg ] || git clone --depth 1 --branch $VCPKG https://github.com/microsoft/vcpkg vcpkg
  cmd //c "$(cygpath -w "$WORK/vcpkg/bootstrap-vcpkg.bat")" -disableMetrics
fi
cat >triplets/x64-windows-static.cmake <<'EOF'
set(VCPKG_TARGET_ARCHITECTURE x64)
set(VCPKG_CRT_LINKAGE static)
set(VCPKG_LIBRARY_LINKAGE static)
set(VCPKG_BUILD_TYPE release)
EOF
vcpkg/vcpkg.exe install openssl:x64-windows-static --overlay-triplets="$WORK/triplets" >vcpkg.log

# configure NAME SOURCE OPTIMIZATION [cmake options...]
configure() {
  name=$1
  source=$2
  optimization=$3
  shift 3
  # MSYS would otherwise take the compiler's /switches for paths.
  MSYS_NO_PATHCONV=1 cmake -S "$source" -B "$WORK/$name" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_COMPILER=cl -DCMAKE_CXX_COMPILER=cl \
    -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON \
    -DCMAKE_POLICY_DEFAULT_CMP0069=NEW -DCMAKE_POLICY_DEFAULT_CMP0091=NEW \
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
    "-DCMAKE_C_FLAGS_RELEASE=$optimization /DNDEBUG" \
    "-DCMAKE_CXX_FLAGS_RELEASE=$optimization /DNDEBUG" "$@" >"$name.log"
}

finish() {
  mkdir -p out "$BIN"
  cp "$1/echo.exe" "out/$2.exe"
  cp "$1/echo.exe" "$BIN/$2.exe"
}

# Speed.
configure speed "$HERE" "/O2 /Ob3" -DDATACHANNEL_SOURCE="$WORK/src" \
  -DOPENSSL_ROOT_DIR="$WORK/vcpkg/installed/x64-windows-static" -DOPENSSL_USE_STATIC_LIBS=ON \
  -DOPENSSL_MSVC_STATIC_RT=ON
cmake --build speed -j 4 --target echo >>speed.log
finish speed libdatachannel

# Size.
if [ ! -f mbedtls-$MBEDTLS/.unpacked ]; then
  release="https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-$MBEDTLS"
  curl -fsSL -O "$release/mbedtls-$MBEDTLS.tar.bz2"
  curl -fsSL -O "$release/mbedtls-$MBEDTLS-sha256sum.txt"
  sha256sum -c mbedtls-$MBEDTLS-sha256sum.txt
  tar -xjf mbedtls-$MBEDTLS.tar.bz2
  touch mbedtls-$MBEDTLS/.unpacked
fi
configure mbedtls "$WORK/mbedtls-$MBEDTLS" "/O1 /Gy" -DENABLE_TESTING=OFF -DENABLE_PROGRAMS=OFF \
  -DPython3_EXECUTABLE="$WORK/venv/Scripts/python.exe" -DMBEDTLS_FATAL_WARNINGS=OFF -DMBEDTLS_USER_CONFIG_FILE="$HERE/mbedtls_config.h" \
  -DCMAKE_INSTALL_PREFIX="$WORK/mbedtls-dist"
cmake --build mbedtls -j 4 >>mbedtls.log
cmake --install mbedtls >>mbedtls.log
configure size "$HERE" "/O1 /Gy" -DDATACHANNEL_SOURCE="$WORK/src" -DUSE_MBEDTLS=ON \
  -DCMAKE_PREFIX_PATH="$WORK/mbedtls-dist" \
  "-DCMAKE_CXX_FLAGS=/DWIN32 /D_WINDOWS /utf-8 /EHsc /DMBEDTLS_USER_CONFIG_FILE=\\\"$HERE/mbedtls_config.h\\\"" \
  "-DCMAKE_C_FLAGS=/DWIN32 /D_WINDOWS /utf-8 /DMBEDTLS_USER_CONFIG_FILE=\\\"$HERE/mbedtls_config.h\\\""
cmake --build size -j 4 --target echo >>size.log
finish size libdatachannel_small

ls -l out
