# What the build scripts share: sh build.sh WORK [VERSION]. Set DEFAULT, the newest pinned version, then source
# this. WORK is BENCH_WORK/codec/rivals/NAME; each version builds in a folder of its own in it.
# Sets `here`, `version`, `work` and `bin` (BENCH_WORK/codec/bin).
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
[ $# -ge 1 ] || { echo "sh build.sh WORK [VERSION]" >&2; exit 2; }
version=${2:-$DEFAULT}
mkdir -p "$1/$version"
free=$(df -Pk "$1" | awk 'NR == 2 { print int($4 / 1048576) }')
[ "$free" -ge 8 ] || { echo "only $free GB free; 8 are needed to build" >&2; exit 1; }
work=$(cd "$1/$version" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1/../../bin"
bin=$(cd "$1/../../bin" && pwd -W 2>/dev/null || pwd)

# get URL SHA256 FILE: downloads to FILE in its own folder and refuses other bytes.
get() {
  mkdir -p "$(dirname "$3")"
  [ -f "$3" ] || curl -sSfL -o "$3" "$1"
  echo "$2  $3" | sha256sum -c --quiet -
}

# A CMake and a Ninja of our own, one for all builds, in BENCH_WORK/codec/cmake: a folder per version would make
# the paths of CMake's own files longer than the 260 characters that Ninja can open.
cmake_tools() {
  [ -x "$bin/../cmake/Scripts/cmake.exe" ] || {
    uv venv -q --allow-existing "$bin/../cmake"
    VIRTUAL_ENV="$bin/../cmake" uv pip install -q cmake==3.31.6 ninja==1.11.1.4
  }
}

# msvc LINE...: runs the lines as a batch file in the x64 environment of the Visual Studio Build Tools.
msvc() {
  vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
  vs=$("$vswhere" -products '*' -latest -property installationPath | tr -d '\r')
  {
    echo "@echo off"
    # Git Bash drops variables with brackets in their names, and setuptools looks for Visual Studio with this one.
    echo "set \"ProgramFiles(x86)=C:\\Program Files (x86)\""
    echo "call \"$vs\\VC\\Auxiliary\\Build\\vcvars64.bat\" >nul || exit /b 1"
    [ ! -d "$bin/../cmake" ] || echo "set PATH=$(cygpath -w "$bin/../cmake/Scripts");%PATH%"
    echo "cd /d \"$(cygpath -w "$work")\" || exit /b 1"
    for line in "$@"; do echo "$line || exit /b 1"; done
  } > "$work/build.bat"
  cmd //c "$(cygpath -w "$work/build.bat")"
}

# Flags for the compiler and the linker, the same for every C rival: full optimization, link-time code
# generation, and the C runtime linked in.
CL_FLAGS="/nologo /O2 /GL /Gy /Gw /MT /DNDEBUG"
LINK_FLAGS="/link /LTCG /OPT:REF /OPT:ICF"
CMAKE_FLAGS="-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"

# unpack ARCHIVE DIR [TAR_OPTION...]: into DIR, unless it is there.
unpack() {
  [ -d "$2" ] && return
  mkdir -p "$2.part"
  archive=$1 dir=$2
  shift 2
  tar --force-local -xf "$archive" -C "$dir.part" "$@"
  mv "$dir.part" "$dir"
}

# The build tree, with its downloads, goes when the script ends well: only the programs in `bin` are needed.
# A tree that failed stays, to be looked at.
trap 'status=$?; cd /; [ $status -ne 0 ] || rm -rf "$work"' EXIT
