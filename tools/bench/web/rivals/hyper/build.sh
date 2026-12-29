#!/bin/sh
# hyper 1.x with tokio-tungstenite, built with Cargo. Run from Git Bash: sh build.sh WORK [VERSION]
# VERSION is that of hyper, and it brings the tokio and tokio-tungstenite of its time. `locks/VERSION.lock` pins the
# rest. Also builds `hyper_small@VERSION.exe`, the same program built for size.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
out=$(cd "$work/../.." && pwd -W 2>/dev/null || pwd)/bin
version=${2:-1.13.1}
features=""
case $version in
  1.13.1) util=0.1.22 tokio=1.55.1 ws=0.30.0 ;;
  1.10.1) util=0.1.20 tokio=1.52.1 ws=0.29.0 ;;
  1.5.0) util=0.1.10 tokio=1.41.0 ws=0.24.0 features="--features old_config" ;;
  *) echo "no pinned hyper $version" >&2; exit 1 ;;
esac
src="$work/src-$version"
mkdir -p "$out" "$src/src"
cp "$here/src/main.rs" "$src/src/"
sed -e "s/^hyper = { version = \"=[0-9.]*\"/hyper = { version = \"=$version\"/" \
  -e "s/^hyper-util = { version = \"=[0-9.]*\"/hyper-util = { version = \"=$util\"/" \
  -e "s/^tokio = { version = \"=[0-9.]*\"/tokio = { version = \"=$tokio\"/" \
  -e "s/^tokio-tungstenite = { version = \"=[0-9.]*\"/tokio-tungstenite = { version = \"=$ws\"/" \
  "$here/Cargo.toml" > "$src/Cargo.toml"
cp "$here/locks/$version.lock" "$src/Cargo.lock"
for profile in release small; do
  RUSTFLAGS="-C target-feature=+crt-static" CARGO_TARGET_DIR="$work/target-$version" \
    cargo build --quiet --locked --profile "$profile" $features --manifest-path "$src/Cargo.toml" --target x86_64-pc-windows-msvc
done
target="$work/target-$version/x86_64-pc-windows-msvc"
cp "$target/release/web-bench-hyper.exe" "$out/hyper@$version.exe"
cp "$target/small/web-bench-hyper.exe" "$out/hyper_small@$version.exe"
# The build tree is hundreds of megabytes.
rm -rf "$work/target-$version" "$src"
ls -l "$out/hyper@$version.exe" "$out/hyper_small@$version.exe"
