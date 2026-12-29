#!/bin/sh
# sh build.sh WORK [VERSION] : builds the echo with rustrtc VERSION for speed and for size, as
# rustrtc@VERSION.exe and rustrtc_small@VERSION.exe in ${BIN:-WORK/../../bin}.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
newest=0.6.18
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
# The library as released cannot finish DTLS with a peer that has to show its certificate.
if [ -f certificate-request.patch ]; then
    patch -s -p1 -d "$work/v/rustrtc" < certificate-request.patch
    sed -i 's|"src/transports/dtls/mod.rs":"[0-9a-f]*",\?||' "$work/v/rustrtc/.cargo-checksum.json"
fi
for profile in release small; do
    cargo build --locked --profile "$profile" \
        --config 'source.crates-io.replace-with="vendored"' \
        --config "source.vendored.directory=\"$work/v\""
done
cp "$CARGO_TARGET_DIR/release/echo.exe" "$bin/rustrtc@$version.exe"
cp "$CARGO_TARGET_DIR/small/echo.exe" "$bin/rustrtc_small@$version.exe"
rm -rf "$work/v"
