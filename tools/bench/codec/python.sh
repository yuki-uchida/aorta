#!/bin/sh
# Makes the Python of the quality check in BENCH_WORK/codec/venv: sh python.sh BENCH_WORK/codec
# pesq has no wheel for Windows, so it is compiled. Needs uv and the Visual Studio C++ build tools.
set -- "$1/work/quality" 1
DEFAULT=1
. "$(dirname "$0")/rivals/common.sh"
uv venv -q --allow-existing -p 3.12 "$bin/../venv"
msvc "set \"VIRTUAL_ENV=$(cygpath -w "$bin/../venv")\"" \
  "set DISTUTILS_USE_SDK=1&& set MSSdk=1&& uv pip install -q numpy==2.3.5 pesq==0.0.4"
