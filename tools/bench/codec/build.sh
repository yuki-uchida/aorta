#!/bin/sh
# Builds every contestant into BENCH_WORK/codec/bin: sh build.sh BENCH_WORK/codec
# A rival whose programs are there is not built again; delete them to build it anew. Each build tree is deleted.
# Needs blood, git, uv, cargo, the Visual Studio C++ build tools, Go (or GO=path/to/go) and Node.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
[ $# -eq 1 ] || { echo "sh build.sh BENCH_WORK/codec" >&2; exit 2; }
work=$1
mkdir -p "$work/bin"

sh "$here/past.sh" "$work"
for about in "$here"/rivals/*/about.json; do
  rival=$(basename "$(dirname "$about")")
  # The versions that about.json names.
  for version in $(node -e 'console.log(Object.keys(require(process.argv[1]).releases).join(" "))' "$about"); do
    [ -f "$work/bin/$rival@$version.exe" ] || sh "$here/rivals/$rival/build.sh" "$work/rivals/$rival" "$version"
  done
done
# The Python of the quality check. pesq has no wheel for Windows, so it is compiled.
[ -f "$work/venv/Lib/site-packages/numpy/__init__.py" ] && ls "$work"/venv/Lib/site-packages/pesq/*.pyd >/dev/null 2>&1 || (
  set -- "$work/rivals/quality" 1
  DEFAULT=1
  . "$here/rivals/common.sh"
  uv venv -q --allow-existing -p 3.12 "$bin/../venv"
  msvc "set \"VIRTUAL_ENV=$(cygpath -w "$bin/../venv")\"" "set DISTUTILS_USE_SDK=1&& set MSSdk=1&& uv pip install -q numpy==2.3.5 pesq==0.0.4"
)
