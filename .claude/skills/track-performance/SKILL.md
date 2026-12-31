---
name: track-performance
description: Measure a library of aortum (evloop, web, rtc, turn, sound, voice, studio) next to other implementations, log what a change did to CPU, memory and size, and redraw the charts in the README. Use after any change in lib/ or apps/turn that can touch speed, memory or size, when tuning, when a rival has a new release, when adding a rival or a library to the comparison, or when asked which library to choose for a product.
---

# Track performance

Two readers use these numbers. We use them to decide what to tune next. Others use them to choose a library for a commercial product, where
aortum itself is often no option. So the others are measured as fairly as ours, and in several versions.

Read `docs/benchmark/tracking.md` first. It has the commands and says what the numbers mean.

## After a change

1. Commit it. The subject of the commit is the name of the change in the chart, so say what changed, not "fix".
2. `node tools/bench/track.mjs run LIBRARY` with `BENCH_WORK` set to the folder that holds the rivals' builds. If nothing depends on the numbers
   today, leave it to the nightly run (`tools/bench/nightly.py`), which measures whatever is on `public`, and look at its commit then.
3. Look at the chart and at the effect that `docs/performance.md` names. If it says nothing, the change had no effect beyond the noise.
4. A change that brings nothing goes out again, unless it makes the code simpler. Write it into `docs/benchmark/attempts-LIBRARY.tsv` with
   the numbers and the reason, so that nobody tries it again.
5. Commit `docs/` and `README.md`.

## When a rival has a new release

1. `node tools/bench/track.mjs newest` lists the rivals whose newest release we haven't measured.
2. Read its changelog. Add the version, its date, and what it says about speed, memory or size, with a link, to the rival's
   `about.json`. Never from memory.
3. Build it with its `build.sh`, then `track.mjs run LIBRARY`. It measures the new version and the one before in the same session.

## Rules that keep the numbers honest

- All contestants take turns in one session. Compare numbers of different sessions only roughly.
- Give a rival its best sensible setup: a release build, its better build for each number, its own recommended options. If it needs a patch to work at
  all, keep the patch in the repository and say what it does.
- A trial that lost or damaged something is `failed`, for us too. Find the reason before you believe a number, above all a good one.
- Listen at and send to 127.0.0.1 only.
- Don't wait for a quiet computer and don't stop programs of others.
- Say where a rival is better. The page is worth nothing to someone who chooses if it only shows what we win.
