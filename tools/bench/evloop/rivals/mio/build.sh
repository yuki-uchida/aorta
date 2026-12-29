#!/bin/sh
# mio echo server in Rust. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is one that has a file in locks/. Needs cargo (Rust 1.96.0, MSVC) on the PATH.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W)
version=${2:-1.2.6}
[ -f "$here/locks/$version.lock" ] || { echo "no locks/$version.lock" >&2; exit 2; }
mkdir -p "$1" "$1/../../bin"
work=$(cd "$1" && pwd -W)
bin=$(cd "$1/../../bin" && pwd -W)
mkdir -p "$work/src-$version"
src="$work/src-$version"
cp -r "$here/src" "$here/Cargo.toml" "$src/"
sed -i "s/\(^mio = { version = \"=\)[0-9.]*/\1$version/" "$src/Cargo.toml"
cp "$here/locks/$version.lock" "$src/Cargo.lock"
export CARGO_HOME="$(cygpath -w "$work/cargo-home")"
export CARGO_TARGET_DIR="$(cygpath -w "$work/target-$version")"
export RUSTFLAGS="-C target-feature=+crt-static"

build() { # profile output features...
  profile=$1 output=$2
  shift 2
  cargo build --locked --manifest-path "$src/Cargo.toml" --profile "$profile" "$@"
  cp "$work/target-$version/$profile/echo_mio.exe" "$bin/$output@$version.exe"
}
build release mio
build small mio_small
rm -rf "$work/target-$version" "$src" "$work/cargo-home"
