#!/bin/sh
# rubato with the Rust on the PATH (tried with 1.96, MSVC): sh build.sh WORK [5.2.0|3.0.0|0.16.2]
# Each version has its own glue, manifest and lock file in a folder here; `common.rs` is the timing.
DEFAULT=5.2.0
. "$(dirname "$0")/../common.sh"
case $version in
  5.2.0) glue=v5 ;;
  3.0.0) glue=v3 ;;
  0.16.2) glue=v0_16 ;;
  *) echo "no pinned version $version" >&2; exit 2 ;;
esac
export CARGO_HOME="$work/cargo" CARGO_TARGET_DIR="$work/target" RUSTFLAGS="-C target-feature=+crt-static"
cargo build --release --locked --manifest-path "$here/$glue/Cargo.toml"
cp "$work/target/release/rubato_bench.exe" "$bin/rubato@$version.exe"
ls -l "$bin/rubato@$version.exe"
