#!/bin/sh
# Builds the libpeer echo from nothing: sh build.sh WORK [VERSION]
# Needs git, curl, uv and a POSIX shell (Git Bash). libpeer has no releases, so
# VERSION is DATE-COMMIT. Makes BIN/libpeer@VERSION.exe (speed) and
# BIN/libpeer_small@VERSION.exe (size), BIN being WORK/../../bin unless set.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
WORK=$(cd "$1" && pwd -W 2>/dev/null || pwd)
BIN=${BIN:-$WORK/../../bin}
mkdir -p "$BIN"
BIN=$(cd "$BIN" && pwd -W 2>/dev/null || pwd)

NEWEST=2026-08-23-5b849de
VERSION=${2:-$NEWEST}
COMMIT=${VERSION##*-}
# What differs for an older version is in versions/VERSION/: a patch of its own.
PATCH=$HERE/libpeer.patch
[ ! -f "$HERE/versions/$VERSION/libpeer.patch" ] || PATCH=$HERE/versions/$VERSION/libpeer.patch
LLVM=20261215
LLVM_SHA256=3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797

# git and the compiler cannot open paths beyond 260 characters, and the
# submodules nest deeply: work through a drive letter, removed on exit.
if command -v cygpath >/dev/null; then
  for letter in W V U T S R Q P; do
    if cmd //c subst $letter: "$(cygpath -w "$WORK")" >/dev/null; then break; fi
  done
  trap 'cd /; cmd //c subst $letter: //d >/dev/null' EXIT
  WORK=$letter:
fi
cd "$WORK/"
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

SOURCE=$WORK/src-$VERSION
if [ ! -d "$SOURCE" ]; then
  git clone -c core.autocrlf=false https://github.com/sepfy/libpeer "$SOURCE"
  git -C "$SOURCE" checkout -q "$COMMIT"
fi
# fetch DIR PATH...: checks out each submodule of DIR at PATH at the commit that
# DIR pins. Not `git submodule`, which fails on long paths even under a drive
# letter. Also completes a fetch that the network broke off.
fetch() (
  parent=$1
  shift
  for path; do
    key=$(git -C "$parent" config -f .gitmodules --get-regexp '\.path$' | tr -d '\r' |
      awk -v path="$path" '$2 == path { sub(/\.path$/, "", $1); print $1 }')
    url=$(git -C "$parent" config -f .gitmodules "$key.url")
    commit=$(git -C "$parent" rev-parse "HEAD:$path")
    [ -e "$parent/$path/.git" ] || git -c init.defaultBranch=main init -q "$parent/$path"
    if [ "$(git -C "$parent/$path" rev-parse -q --verify HEAD)" != "$commit" ]; then
      git -C "$parent/$path" fetch -q --depth 1 "$url" "$commit"
      git -C "$parent/$path" -c advice.detachedHead=false checkout -q FETCH_HEAD
    fi
    if [ -f "$parent/$path/.gitmodules" ]; then
      fetch "$parent/$path" $(git -C "$parent/$path" config -f .gitmodules --get-regexp '\.path$' | tr -d '\r' | awk '{ print $2 }')
    fi
  done
)
fetch "$SOURCE" third_party/mbedtls third_party/libsrtp third_party/usrsctp
if ! git -C "$SOURCE" apply --reverse --check --ignore-whitespace "$PATCH" 2>/dev/null; then
  git -C "$SOURCE" apply --ignore-whitespace "$PATCH"
fi

MBED_CONFIG="-DMBEDTLS_USER_CONFIG_FILE=\\\"$HERE/config.h\\\" -DTF_PSA_CRYPTO_USER_CONFIG_FILE=\\\"$HERE/crypto_config.h\\\""

# build NAME OPTIMIZATION
build() {
  flags="$2 -flto -ffunction-sections -fdata-sections"
  out="$WORK/$1@$VERSION"
  dist="$out/dist"

  dependency() {
    name=$1
    source=$2
    shift 2
    cmake -S "$SOURCE/third_party/$source" -B "$out/$name" -G Ninja \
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
    eval clang $flags -w -c "$SOURCE/src/$source.c" -o "$out/obj/$source.o" $DEFINES
  done
  eval clang $flags -Wall -c "$HERE/echo.c" -o "$out/obj/echo.o" $DEFINES

  clang $flags -static -s -fuse-ld=lld -Wl,--gc-sections "$out"/obj/*.o -o "$out/$1.exe" \
    -L"$dist/lib" -lsrtp2 -lusrsctp -lmbedtls -lmbedx509 -lmbedcrypto \
    -lpthread -lws2_32 -liphlpapi -lbcrypt
  cp "$out/$1.exe" "$BIN/$1@$VERSION.exe"
}

# ECDSA certificates instead of RSA, and STUN keepalives so that a silent peer's
# call ends: both are options of libpeer's config.h.
DEFINES="$MBED_CONFIG -DCONFIG_DTLS_USE_ECDSA=1 -DCONFIG_STUN_KEEPALIVE_INTERVAL=5000 \
  -DLOG_LEVEL=-1 -D__BYTE_ORDER=__LITTLE_ENDIAN -DDISABLE_PEER_SIGNALING=1 \
  -I\"$HERE/shim\" -I\"$SOURCE/src\" -I\"\$dist/include\""

build libpeer -O3
build libpeer_small -Os
ls -l "$BIN"/libpeer*@"$VERSION".exe
