#!/bin/sh
# The turn crate 0.17.5 (webrtc-rs) in a minimal server, for Windows with MSVC.
# Run from Git Bash: sh build.sh WORK
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
real=$(cd "$1" && pwd -W)
out=$(cd "$real/../.." && pwd -W)/bin
# Some build paths go past the 260 characters of MAX_PATH below a deep folder, so WORK is mapped to
# a free drive letter for as long as the build runs.
for letter in Q R S T U V W; do
  if MSYS_NO_PATHCONV=1 subst $letter: "$(cygpath -w "$real")" >/dev/null 2>&1; then drive=$letter; break; fi
done
[ -n "${drive:-}" ] || { echo "no free drive letter" >&2; exit 1; }
trap 'cd /; MSYS_NO_PATHCONV=1 subst $drive: /d' EXIT
work=$drive:

export CARGO_HOME="$work/cargo-home" CARGO_TARGET_DIR="$work/target"
export RUSTFLAGS="-C target-cpu=x86-64-v3 -C target-feature=+crt-static"
export CFLAGS=/arch:AVX2
# Built from a copy, so that no build file lands next to the sources.
rm -rf "$work/src" && mkdir -p "$work/src"
cp -r "$here/Cargo.toml" "$here/Cargo.lock" "$here/src" "$work/src/"
cargo build --release --locked -j "${JOBS:-4}" --manifest-path "$work/src/Cargo.toml" \
  --target x86_64-pc-windows-msvc

mkdir -p "$out"
cp "$work/target/x86_64-pc-windows-msvc/release/webrtc-rs-turn-server.exe" "$out/webrtc-rs.exe"
ls -l "$out/webrtc-rs.exe"
