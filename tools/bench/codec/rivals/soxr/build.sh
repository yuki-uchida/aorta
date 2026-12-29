#!/bin/sh
# libsoxr as a static library, with its SIMD code: sh build.sh WORK [0.1.3|0.1.2|0.1.1]
DEFAULT=0.1.3
. "$(dirname "$0")/../common.sh"
case $version in
  0.1.3) sha=b111c15fdc8c029989330ff559184198c161100a59312f5dc19ddeb9b5a15889 ;;
  0.1.2) sha=54e6f434f1c491388cd92f0e3c47f1ade082cc24327bdc43762f7d1eefe0c275 ;;
  0.1.1) sha=dcc16868d1a157079316f84233afcc2b52dd0bd541dd8439dc25bceb306faac2 ;;
  *) echo "no pinned version $version" >&2; exit 2 ;;
esac
get "https://downloads.sourceforge.net/project/soxr/soxr-$version-Source.tar.xz" $sha "$work/dl/soxr.tar.xz"
# Two symbolic links for its own checks, which Windows may not make.
unpack "$work/dl/soxr.tar.xz" "$work/src" --exclude="*/inst-check-soxr-lsr"
cmake_tools
src="src\\soxr-$version-Source"
msvc "cmake -S $src -B lib $CMAKE_FLAGS -DCMAKE_POLICY_DEFAULT_CMP0069=NEW -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_EXAMPLES=OFF -DWITH_OPENMP=OFF -DWITH_LSR_BINDINGS=OFF" \
  "cmake --build lib --parallel 4" \
  "cl $CL_FLAGS /I$src\\src /Fesoxr.exe \"$(cygpath -w "$here/main.c")\" lib\\src\\soxr.lib $LINK_FLAGS"
cp "$work/soxr.exe" "$bin/soxr@$version.exe"
ls -l "$bin/soxr@$version.exe"
