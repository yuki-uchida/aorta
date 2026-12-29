#!/bin/sh
# sh build.sh WORK : downloads the locked crates into WORK and builds the echo for speed and for size.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
name=$(basename "$src")
mkdir -p "$1"
work=$(cd "$1" && { pwd -W 2>/dev/null || pwd; })
bin="$work/../../bin"
mkdir -p "$bin"
export CARGO_HOME="$work/cargo" CARGO_TARGET_DIR="$work/t" CARGO_BUILD_JOBS=4
export RUSTFLAGS="-C target-feature=+crt-static -C target-cpu=x86-64-v3"
cd "$src"
# Vendored sources have short paths: MSVC can't open headers past 260 characters.
cargo vendor --locked "$work/v" > /dev/null
for profile in release small; do
    cargo build --locked --profile "$profile" \
        --config 'source.crates-io.replace-with="vendored"' \
        --config "source.vendored.directory=\"$work/v\""
done
cp "$work/t/release/echo.exe" "$bin/$name.exe"
cp "$work/t/small/echo.exe" "$bin/${name}_small.exe"
