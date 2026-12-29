#!/bin/sh
# libopus, as CMake builds it by default (libopus@VERSION.exe) and, the newest, with every intrinsic off
# (libopus_plain@VERSION.exe): sh build.sh WORK [1.6.1|1.5.2|1.4]
DEFAULT=1.6.1
. "$(dirname "$0")/../common.sh"
case $version in
  1.6.1) sha=6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1 ;;
  1.5.2) sha=65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1 ;;
  1.4) sha=c9b32b4253be5ae63d1ff16eea06b94b5f0f2951b7a02aceef58e3a3ce49c51f ;;
  *) echo "no pinned version $version" >&2; exit 2 ;;
esac
get "https://downloads.xiph.org/releases/opus/opus-$version.tar.gz" $sha "$work/dl/opus.tar.gz"
unpack "$work/dl/opus.tar.gz" "$work/src"
cmake_tools
src="src\\opus-$version"

build() { # NAME CMAKE_OPTION...
  name=$1
  shift
  msvc "cmake -S $src -B $name $CMAKE_FLAGS -DCMAKE_POLICY_DEFAULT_CMP0069=NEW -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DOPUS_STATIC_RUNTIME=ON $*" \
    "cmake --build $name --parallel 4" \
    "cl $CL_FLAGS /arch:SSE2 /I$src\\include /Fo$name\\main.obj /Fe$name\\$name.exe \"$(cygpath -w "$here/main.c")\" $name\\opus.lib $LINK_FLAGS"
  cp "$work/$name/$name.exe" "$bin/$name@$version.exe"
}
build libopus
# Without intrinsics only of the newest release.
[ "$version" != "$DEFAULT" ] || build libopus_plain -DOPUS_DISABLE_INTRINSICS=ON
ls -l "$bin"/libopus*@"$version".exe
