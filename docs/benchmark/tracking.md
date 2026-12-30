# How the libraries are tracked

For each library we keep what it cost after each change that mattered, next to other implementations of the same thing and their versions. [performance.md](../performance.md) and the charts in the README are drawn from that. We use it to decide what to tune next. It is also meant for people who choose a library for a product, so the others are measured as fairly as ours.

## After a change

```sh
node tools/bench/track.mjs run rtc
```

It builds our contestant from the commit that was measured last and from the newest one, lets both and all rivals take turns, adds the numbers to `history/rtc.jsonl`, and writes the charts, `docs/performance.md` and the part of the README between its marks. The subject of the commit becomes the name of the change, so write it for a reader of the chart. If the library hasn't changed since, nothing happens. Commit what it wrote.

| Command | What it does |
| --- | --- |
| `node tools/bench/track.mjs run LIBRARY COMMIT...` | Measures the commits that you name, all in one session |
| `node tools/bench/track.mjs build LIBRARY` | Downloads and builds all versions of the rivals that aren't there yet |
| `node tools/bench/track.mjs newest` | Asks the registries which rivals have a release that we haven't measured |
| `node tools/bench/track.mjs draw` | Draws everything again from the histories |
| `node tools/bench/track.mjs add LIBRARY FILE COMMIT...` | Adds a session from trials that `run` has already written to FILE |

`BENCH_WORK` is the folder for builds and results, `tools/bench/work` if it isn't set. `BENCH_ROUNDS` is the number of trials of each contestant, and `BENCH_PATIENCE_S` how many seconds a run may wait in all for a quiet computer, 1800 if it isn't set.

`node --test tools/bench/metered.test.mjs tools/bench/track/history.test.mjs` checks the rules below about which trials and sessions count. Run it after a change to `metered.mjs`, `work.mjs` or `history.mjs`.

## What the numbers mean

- **A session** is one run in which all contestants took turns, so that all met the same noise. Only numbers of one session can be compared exactly. That is why the line in a chart is broken between sessions, and why each session measures the last commit once more.
- **Each number** is the median of five trials. The history has the lowest, the highest and the number of trials too. Someone who fails too often to get five has fewer, and with fewer than three there is no number. An effect of a change is only named if the trials before and after it don't overlap.
- **A quiet computer.** The same work costs up to twice as much processor time while other programs keep all cores busy. So a trial waits for a quiet moment, though no run waits longer than half an hour in all, and everyone gets trials until five of them did their work while other programs used at most a quarter of the processors, and the five with the least disturbance count. After 15 trials it is over, and then a more disturbed one may be among the five. What the load program uses isn't a disturbance: it works more for a fast contestant. A run that was stopped goes on where it was if the computer, the contestants, the work and the number of rounds are still the same. Otherwise it starts anew.
- **A session on a busy computer isn't added.** Everything can be slower even in trials in which the others seem to use little, maybe because all cores share the caches and the power. Each session measures the last commit and the last versions once more. `run` and `add` refuse it if those took over 15 % longer than last time in the middle, in one kind of work that at least three of them do, or in all kinds together, where each program has one vote. The trials stay in the work folder. Two things it can't tell: whether the first session of a library was quiet, and whether a single kind of work with only one or two repeated programs was disturbed, such as encoding G.722.
- **A trial that didn't do its work doesn't count.** The load programs check every byte and every number of a message. A trial fails if something comes back wrong or twice, if more gets lost than the benchmark allows (nothing on a TCP connection or a data channel), if less work was done than planned, or if the meter looked at another time than the work took. Trials with different settings, builds, load programs or versions of the meter can't become one session, and the benchmark refuses to add them to one file.
- **Ours is always one program**, built with `--opt s --lto full`. If a rival has a build for speed and one for size, each number is from the better one. Two numbers that belong together, such as the CPU of a trial and its delay or loss, are from the same one.
- **An old library may need an old contestant.** `variants` next to ours has the few lines that were different for an earlier API, and in `before` the commit that ended it. Trying which source builds isn't enough: an Opus encoder that wants 48 kHz has the same types as one that wants 16. The studio is tracked itself, so each commit runs its own.
- **Two computers never share a chart.** The charts show the one that measured last. A computer that has never measured a library measures all commits of its history first.

## The rivals

Each one has a folder next to the benchmark, such as `tools/bench/rtc/echoes/str0m`:

- its source, which does the same work as ours,
- `build.sh WORK [VERSION]`, which starts from an empty folder and puts `NAME@VERSION.exe` where the benchmark looks for it,
- `about.json` with its language, license and site, the versions that we measure from old to new, their dates, and what the changelog says about speed, memory and size, with a link. `newest` in it says where to look for later ones,
- `command.json` if it isn't started as `NAME@VERSION.exe PORT`.

For a new release, add it to `about.json`, call `build` and then `run`. It measures the new version and the one before in the same session, so that the difference counts. A version of which a build is missing is left out, and `run` says so. To add a rival, write such a folder and name it in `tools/bench/track/libraries.mjs`. A rival with several programs, such as one for speed and one for size, lists them as `builds`. A build that is another one with other settings also stands in `settings` with the name of its program, such as `soxr_hq` with `soxr`.

## The voice agent

`track.mjs run agent` measures `lib` and `apps/studio` as one program that answers calls, next to Pipecat, LiveKit Agents and TEN Framework, with 5 calls at a time over WebSocket and over WebRTC. [benchmark.md](../benchmark.md) says what a call is and how to build the others. TEN has no WebRTC here and LiveKit Agents no WebSocket, so each misses the numbers of the other. Memory while it waits and the start are from the WebSocket trials, or from WebRTC for LiveKit. What the callers and the made-up AI services use counts as other programs here.

We are one program. The others need all of this installed, measured in MB without compiled caches and without what Windows brings:

| | Packages of the newest version | of the oldest | Also |
| --- | ---: | ---: | --- |
| Pipecat | 408 | 642 | Python 3.12, 54 MB |
| LiveKit Agents | 385 | 302 | Python 3.12, 54 MB, and the LiveKit server, 63 MB |
| TEN Framework | 162 | 128 | Python 3.10, 52 MB, and MinGW's libraries |

What differs between the versions, beside the framework itself:

- **Dependencies** of Pipecat and LiveKit Agents are those of the day of the version's release. TEN's Python base library `ten_ai_base` (0.7.67) and its detector `ten-vad` (1.0.6.10) are the same for all three versions, and so are its Python packages' names.
- **Pipecat 0.0.98** has no turn strategies. A turn ends 50 ms after the detector's silence: with no wait at all it keeps a processor busy while it waits.
- **LiveKit Agents 1.3.6** has no built-in detector, so it gets the Silero plugin, which a job loads ahead.
- **LiveKit Agents 1.6.5** needed 5.4 GB for five calls with the light setting and 5.9 GB with the full one, where 1.9.7 needed 0.5. We think that much of it is its own speech detector, not our settings. We called the detector it brings (`livekit-local-inference` 0.2.6) from one thread after another, without the rest of LiveKit: the program had 532 MB before and 1173 MB after 20 more threads, 32 MB for each. LiveKit 1.6.5 hands every 32 ms of sound to a pool of threads, which may grow to 20 for each call on this computer. We didn't count how many it used in the trials, and all 20 would explain about two thirds of the growth. With 1.9.7, which gives each call one thread for that, the same test (0.3.2) went from 17 to 19 MB. We didn't look for the version that changed it.
- **WebRTC sound stays on 127.0.0.1** for us and for Pipecat, whose library would offer the addresses of the network cards. LiveKit's needs one.

## In CI

The command is the same: `track.mjs run` for each library on every push to `main`, then a commit of `docs/` and the README. `track.mjs newest` once a week tells of new releases of the others. No step needs a person, except adding a version with its notes. What to know before:

- The first run measures the whole history and all versions on that computer, which takes one to two hours for `rtc`.
- Runners that a service hosts change their processor from run to run. Set `BENCH_MACHINE` to a fixed name for them, and trust the comparison inside a session more than the line across sessions. A computer of one's own is better.
- The sizes don't depend on the computer.
