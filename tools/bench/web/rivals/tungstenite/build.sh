#!/bin/sh
# httparse and tungstenite on memory, built with Cargo. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is that of tungstenite; `locks/VERSION.lock` pins the rest.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin
version=${2:-0.30.0}
[ -f "$here/locks/$version.lock" ] || { echo "no pinned tungstenite $version" >&2; exit 1; }
features=""
[ "$version" = 0.24.0 ] && features="--features old_config"
src="$work/src-$version"
mkdir -p "$out" "$src/src"
cp "$here/src/main.rs" "$src/src/"
sed "s/^tungstenite = { version = \"=[0-9.]*\"/tungstenite = { version = \"=$version\"/" "$here/Cargo.toml" > "$src/Cargo.toml"
cp "$here/locks/$version.lock" "$src/Cargo.lock"
RUSTFLAGS="-C target-feature=+crt-static" CARGO_TARGET_DIR="$work/target-$version" \
  cargo build --quiet --locked --release $features --manifest-path "$src/Cargo.toml" --target x86_64-pc-windows-msvc
cp "$work/target-$version/x86_64-pc-windows-msvc/release/web-bench-inside.exe" "$out/tungstenite@$version.exe"
rm -rf "$work/target-$version" "$src"
ls -l "$out/tungstenite@$version.exe"
