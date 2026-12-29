#!/bin/sh
# sh build.sh WORK [VERSION] : builds the echo with webrtc VERSION for speed and for size, as
# webrtc-rs@VERSION.exe and webrtc-rs_small@VERSION.exe in ${BIN:-WORK/../../bin}.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
newest=0.21.5
version=${2:-$newest}
crate=$src
[ "$version" = "$newest" ] || crate=$src/versions/$version
mkdir -p "$1"
work=$(cd "$1" && { pwd -W 2>/dev/null || pwd; })
bin=${BIN:-$work/../../bin}
mkdir -p "$bin"
export CARGO_HOME="${CARGO_HOME:-$work/cargo}" CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$work/t}" CARGO_BUILD_JOBS=4
export RUSTFLAGS="-C target-feature=+crt-static -C target-cpu=x86-64-v3"
cd "$crate"
# Vendored sources have short paths: MSVC can't open headers past 260 characters.
rm -rf "$work/v"
cargo vendor --locked "$work/v" > /dev/null
for profile in release small; do
    cargo build --locked --profile "$profile" \
        --config 'source.crates-io.replace-with="vendored"' \
        --config "source.vendored.directory=\"$work/v\""
done
cp "$CARGO_TARGET_DIR/release/echo.exe" "$bin/webrtc-rs@$version.exe"
cp "$CARGO_TARGET_DIR/small/echo.exe" "$bin/webrtc-rs_small@$version.exe"
rm -rf "$work/v"
