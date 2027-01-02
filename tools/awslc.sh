#!/bin/sh
# Builds AWS-LC for optional/awslc. Only programs that depend on that package need it.
# Usage: sh tools/awslc.sh   (needs git, cmake, ninja and a C compiler)
set -eu
cd "$(dirname "$0")/../optional/awslc"

version=v5.19.0
commit=99ba05918ab9a80159d7404f8aefc2c21fb668ed
[ "$(cat vendor/commit 2>/dev/null || true)" != "$commit" ] || { echo "ok: AWS-LC $version is built"; exit 0; }

rm -rf vendor
# Blood links programs for macOS 15.
export MACOSX_DEPLOYMENT_TARGET=15.0
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$version" https://github.com/aws/aws-lc vendor/source
[ "$(git -C vendor/source rev-parse HEAD)" = "$commit" ] || { echo "AWS-LC $version is not commit $commit" >&2; exit 1; }
cmake -GNinja -S vendor/source -B vendor/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DBUILD_TESTING=OFF -DBUILD_TOOL=OFF -DDISABLE_GO=ON -DDISABLE_PERL=ON >/dev/null
ninja -C vendor/build crypto >/dev/null
mkdir vendor/lib
cp vendor/build/crypto/libcrypto.a vendor/lib/
cp -R vendor/source/include vendor/include
cp vendor/source/LICENSE vendor/LICENSE
rm -rf vendor/build vendor/source
echo "$commit" >vendor/commit
echo "ok: built AWS-LC $version"
