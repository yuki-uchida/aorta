#!/bin/sh
# The turn crate (webrtc-rs) in a minimal server, for Windows with MSVC.
# Run from Git Bash: sh build.sh WORK [VERSION], VERSION 0.17.5 (the default), 0.17.2 or 0.10.0.
# Puts webrtc-rs@VERSION.exe into ${BIN:-WORK/../../bin}.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
version=${2:-0.17.5}
case $version in
  0.17.5) pins=$here ;;
  0.17.2 | 0.10.0) pins=$here/versions/$version ;;
  *) echo "unknown version $version" >&2; exit 1 ;;
esac
mkdir -p "$1"
real=$(cd "$1" && pwd -W)
out=${BIN:-$real/../../bin}
mkdir -p "$out"
out=$(cd "$out" && pwd -W)
# Some build paths go past the 260 characters of MAX_PATH below a deep folder, so WORK is mapped to
# a free drive letter for as long as the build runs.
for letter in Q R S T U V W; do
  if MSYS_NO_PATHCONV=1 subst $letter: "$(cygpath -w "$real")" >/dev/null 2>&1; then drive=$letter; break; fi
done
[ -n "${drive:-}" ] || { echo "no free drive letter" >&2; exit 1; }
trap 'cd /; MSYS_NO_PATHCONV=1 subst $drive: /d' EXIT
work=$drive:

export CARGO_HOME="$work/cargo-home" CARGO_TARGET_DIR="$work/target-$version"
export RUSTFLAGS="-C target-cpu=x86-64-v3 -C target-feature=+crt-static"
export CFLAGS=/arch:AVX2
# Built from a copy, so that no build file lands next to the sources.
src=$work/src-$version
rm -rf "$src" && mkdir -p "$src"
cp -r "$here/src" "$src/"
cp "$pins/Cargo.toml" "$pins/Cargo.lock" "$src/"
cargo build --release --locked -j "${JOBS:-4}" --manifest-path "$src/Cargo.toml" \
  --target x86_64-pc-windows-msvc

cp "$work/target-$version/x86_64-pc-windows-msvc/release/webrtc-rs-turn-server.exe" "$out/webrtc-rs@$version.exe"
ls -l "$out/webrtc-rs@$version.exe"
