#!/bin/sh
# Builds the libpeer echo from nothing: sh build.sh WORK
# Needs git, curl, uv and a POSIX shell (Git Bash). Makes echo programs
# WORK/out/libpeer.exe (speed) and WORK/out/libpeer_small.exe (size) and copies
# them to ../../bin next to this folder.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
WORK=$(cd "$1" && pwd -W 2>/dev/null || pwd)
BIN=${BIN:-$HERE/../../bin}

COMMIT=5b849de378545c31d34759a145413846953e1366
LLVM=20261215
LLVM_SHA256=3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797

cd "$WORK"
if [ ! -x "llvm-mingw-$LLVM-ucrt-x86_64/bin/clang.exe" ]; then
  mkdir -p dl
  curl -fsSL -o dl/llvm-mingw.zip \
    "https://github.com/mstorsjo/llvm-mingw/releases/download/$LLVM/llvm-mingw-$LLVM-ucrt-x86_64.zip"
  echo "$LLVM_SHA256 *dl/llvm-mingw.zip" | sha256sum -c
  unzip -q dl/llvm-mingw.zip
fi
if [ ! -d venv ]; then
  uv venv venv
  VIRTUAL_ENV="$WORK/venv" uv pip install cmake==4.5.2 ninja==1.13.2 jinja2 jsonschema
fi
PATH="$(cd venv/Scripts && pwd):$PATH"
TOOLS="$WORK/llvm-mingw-$LLVM-ucrt-x86_64/bin"
PATH="$(cd "$TOOLS" && pwd):$PATH"

if [ ! -d src ]; then
  git clone -c core.autocrlf=false https://github.com/sepfy/libpeer src
  git -C src checkout -q $COMMIT
fi
# Also completes a clone that the network broke off.
git -C src submodule update --init --depth 1 third_party/mbedtls third_party/libsrtp third_party/usrsctp
git -C src/third_party/mbedtls submodule update --init --recursive --depth 1
if ! git -C src apply --reverse --check --ignore-whitespace "$HERE/libpeer.patch" 2>/dev/null; then
  git -C src apply --ignore-whitespace "$HERE/libpeer.patch"
fi

MBED_CONFIG="-DMBEDTLS_USER_CONFIG_FILE=\\\"$HERE/config.h\\\" -DTF_PSA_CRYPTO_USER_CONFIG_FILE=\\\"$HERE/crypto_config.h\\\""

# build NAME OPTIMIZATION
build() {
  flags="$2 -flto -ffunction-sections -fdata-sections"
  out="$WORK/$1"
  dist="$out/dist"

  dependency() {
    name=$1
    source=$2
    shift 2
    cmake -S "$WORK/src/third_party/$source" -B "$out/$name" -G Ninja \
      -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang -DCMAKE_AR="$TOOLS/llvm-ar.exe" \
      -DCMAKE_RANLIB="$TOOLS/llvm-ranlib.exe" -DCMAKE_C_FLAGS_RELEASE="$flags -DNDEBUG" \
      -DCMAKE_INSTALL_PREFIX="$dist" -DCMAKE_INSTALL_LIBDIR=lib "$@" >"$out/$name.log"
    cmake --build "$out/$name" -j 4 >>"$out/$name.log"
    cmake --install "$out/$name" >>"$out/$name.log"
  }

  mkdir -p "$out/obj"
  dependency mbedtls mbedtls -DENABLE_TESTING=OFF -DENABLE_PROGRAMS=OFF -DGEN_FILES=ON \
    -DMBEDTLS_FATAL_WARNINGS=OFF -DTF_PSA_CRYPTO_FATAL_WARNINGS=OFF -DPython3_EXECUTABLE="$WORK/venv/Scripts/python.exe" \
    -DCMAKE_C_FLAGS="$MBED_CONFIG"
  dependency srtp libsrtp -DTEST_APPS=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  dependency usrsctp usrsctp -Dsctp_build_programs=OFF -Dsctp_debug=OFF -Dsctp_werror=OFF \
    -Dsctp_inet=OFF -Dsctp_inet6=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5

  # libpeer itself, without its signaling over MQTT and HTTP.
  for source in address agent base64 dtls_srtp ice mdns peer peer_connection ports rtcp rtp sctp sdp socket stun utils; do
    eval clang $flags -w -c "$WORK/src/src/$source.c" -o "$out/obj/$source.o" $DEFINES
  done
  eval clang $flags -Wall -c "$HERE/echo.c" -o "$out/obj/echo.o" $DEFINES

  clang $flags -static -s -fuse-ld=lld -Wl,--gc-sections "$out"/obj/*.o -o "$out/$1.exe" \
    -L"$dist/lib" -lsrtp2 -lusrsctp -lmbedtls -lmbedx509 -lmbedcrypto \
    -lpthread -lws2_32 -liphlpapi -lbcrypt
  mkdir -p "$WORK/out" "$BIN"
  cp "$out/$1.exe" "$WORK/out/"
  cp "$out/$1.exe" "$BIN/"
}

# ECDSA certificates instead of RSA, and STUN keepalives so that a silent peer's
# call ends: both are options of libpeer's config.h.
DEFINES="$MBED_CONFIG -DCONFIG_DTLS_USE_ECDSA=1 -DCONFIG_STUN_KEEPALIVE_INTERVAL=5000 \
  -DLOG_LEVEL=-1 -D__BYTE_ORDER=__LITTLE_ENDIAN -DDISABLE_PEER_SIGNALING=1 \
  -I\"$HERE/shim\" -I\"$WORK/src/src\" -I\"\$dist/include\""

build libpeer -O3
build libpeer_small -Os
ls -l "$WORK/out"
