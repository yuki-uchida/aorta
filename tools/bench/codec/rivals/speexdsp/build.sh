#!/bin/sh
# The resampler of speexdsp, floating point, with its SSE and SSE2 code: sh build.sh WORK [1.2.1|1.2.0|1.2rc3]
DEFAULT=1.2.1
. "$(dirname "$0")/../common.sh"
case $version in
  1.2.1) sha=8c777343e4a6399569c72abc38a95b24db56882c83dbdb6c6424a5f4aeb54d3d ;;
  1.2.0) sha=682042fc6f9bee6294ec453f470dadc26c6ff29b9c9e9ad2ffc1f4312fd64771 ;;
  1.2rc3) sha=4ae688600039f5d224bdf2e222d2fbde65608447e4c2f681585e4dca6df692f1 ;;
  *) echo "no pinned version $version" >&2; exit 2 ;;
esac
get "https://downloads.xiph.org/releases/speex/speexdsp-$version.tar.gz" $sha "$work/dl/speexdsp.tar.gz"
unpack "$work/dl/speexdsp.tar.gz" "$work/src"
src="src\\speexdsp-$version"
# OUTSIDE_SPEEX builds resample.c alone, without the generated configuration of the whole library.
# 1.2rc3 spells the switches for SSE and SSE2 with an underscore.
defines="/DOUTSIDE_SPEEX /DRANDOM_PREFIX=bench /DFLOATING_POINT /DUSE_SSE /DUSE_SSE2 /D_USE_SSE /D_USE_SSE2 /DEXPORT="
msvc "cl $CL_FLAGS $defines /I$src\\include\\speex /I$src\\libspeexdsp /Fespeexdsp.exe $src\\libspeexdsp\\resample.c \"$(cygpath -w "$here/main.c")\" $LINK_FLAGS"
cp "$work/speexdsp.exe" "$bin/speexdsp@$version.exe"
ls -l "$bin/speexdsp@$version.exe"
