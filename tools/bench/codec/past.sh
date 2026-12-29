#!/bin/sh
# Builds `own` against `lib/sound` as it was at earlier commits, and as it is now: sh past.sh WORK
# Each commit gets a detached worktree, which goes as soon as its program is built.
# WORK is BENCH_WORK/codec. Ends with WORK/bin/aorta@COMMIT.exe.
# ca52579 is the parent of f675411. Where the Opus API was different, `codec.blood` is replaced by one
# from `variants/`. If `lib/sound` has changed since the last commit of the list, the checkout itself is built too.
set -eu
here=$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)
mkdir -p "$1/bin" "$1/past"
work=$(cd "$1" && pwd -W 2>/dev/null || pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
last=d189660

for build in ca52579:codec_48 f675411:codec_48 61da215:codec_encoder48 d76fddf:codec_encoder48 \
    10e4c8f:codec ebddd3a:codec 33cca6d:codec $last:codec; do
  commit=${build%:*}
  codec=${build#*:}
  tree=$work/past/$commit
  [ -d "$tree" ] || git -C "$here" worktree add -q --detach "$tree" "$commit"
  mkdir -p "$tree/tools/bench/codec/own"
  cp "$here"/own/*.blood "$tree/tools/bench/codec/own/"
  [ "$codec" = codec ] || cp "$here/variants/$codec.blood" "$tree/tools/bench/codec/own/codec.blood"
  grep -q 'tools/bench/codec/\*' "$tree/workspace.blood" ||
    sed -i 's#"tools/bench/turn/\*"\]#"tools/bench/turn/*", "tools/bench/codec/*"]#; t; s#^\( *members: \[.*\)\]#\1, "tools/bench/codec/*"]#' "$tree/workspace.blood"
  (cd "$tree" && blood build tools/bench/codec/own --release -o "$work/bin/aorta@$commit.exe")
  git -C "$here" worktree remove --force "$tree"
done

if ! git -C "$repo" diff --quiet $last -- lib/sound; then
  commit=$(git -C "$repo" rev-parse --short HEAD)
  git -C "$repo" diff --quiet HEAD -- lib/sound || commit=$commit-dirty
  (cd "$repo" && blood build tools/bench/codec/own --release -o "$work/bin/aorta@$commit.exe")
fi
ls -l "$work"/bin/aorta@*.exe
