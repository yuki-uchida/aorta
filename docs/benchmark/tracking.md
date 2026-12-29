# How the libraries are tracked

For each library we keep what it cost after each change that mattered, next to other implementations of the same thing. [performance.md](../performance.md) and the charts in the README are drawn from that.

## After a change

```sh
node tools/bench/track.mjs run rtc
```

It builds our contestant from the commit that was measured last and from the newest one, lets both and all rivals take turns, adds the numbers to `history/rtc.jsonl`, and writes the charts, `docs/performance.md` and the part of the README between its marks. The subject of the commit becomes the name of the change, so write it for a reader of the chart. If the library hasn't changed since, nothing happens. Commit what it wrote.

| Command | What it does |
| --- | --- |
| `node tools/bench/track.mjs run LIBRARY COMMIT...` | Measures the commits that you name, all in one session |
| `node tools/bench/track.mjs draw` | Draws everything again from the histories |
| `node tools/bench/track.mjs add LIBRARY FILE COMMIT...` | Adds a session from trials that `run` has already written to FILE |

`BENCH_WORK` is the folder for builds and results, `tools/bench/work` if it isn't set. `BENCH_ROUNDS` is the number of trials of each contestant.

## What the numbers mean

- **A session** is one run in which all contestants took turns, so that all met the same noise. Only numbers of one session can be compared exactly. That is why the line in a chart is broken between sessions, and why each session measures the last commit once more.
- **Each number** is the median of the trials that did all their work. The history has the lowest and the highest too. An effect of a change is only named if the trials before and after it don't overlap.
- **Ours is always one program**, built with `--opt s --lto full`. If a rival has a build for speed and one for size, each number is from the better one.
- **Two computers never share a chart.** The charts show the one that measured last. A computer that has never measured a library measures all commits of its history first.

## The rivals

Each one has its source and a `build.sh` next to the benchmark: `tools/bench/rtc/echoes`, `tools/bench/turn/servers`. The script starts from an empty work folder and puts the program where the benchmark looks for it. A rival that hasn't been built is left out, and `run` says so. To add one, write such a folder and name it in `tools/bench/track/libraries.mjs`.

## In CI

The command is the same: `track.mjs run` for each library on every push to `main`, then a commit of `docs/` and the README. No step needs a person. What to know before:

- The first run measures the whole history on that computer, which takes about an hour for `rtc`.
- Runners that a service hosts change their processor from run to run. Set `BENCH_MACHINE` to a fixed name for them, and trust the comparison inside a session more than the line across sessions. A computer of one's own is better.
- The sizes don't depend on the computer.
