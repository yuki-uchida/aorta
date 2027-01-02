# The records behind the benchmarks

| Folder or file | What it belongs to |
| --- | --- |
| This page | [benchmark.md](../benchmark.md): voice agents next to Pipecat, LiveKit Agents and TEN Framework |
| [webrtc/](webrtc/README.md) | [benchmark-webrtc.md](../benchmark-webrtc.md): `lib/rtc` next to other WebRTC libraries |
| [turn/](turn/README.md) | [benchmark-turn.md](../benchmark-turn.md): `apps/turn` next to other TURN servers |
| `history/` and `charts/` | [performance.md](../performance.md): every library after each change, and the others version by version. [tracking.md](tracking.md) says how to add to them |
| `trials/` | Every trial behind the numbers of `sound`, `web`, `evloop` and the voice agents in performance.md, one line each, and in `sound_quality.jsonl` how good the output of each codec was. `node tools/bench/table.mjs FILE` prints the medians and the ranges |
| [sound.md](sound.md) | How the codecs are compared, and how good they sound |
| `attempts-rtc.tsv`, `-turn`, `-web`, `-sound` | What was tried to make each library cheaper, with the numbers before and after, and what was dropped |

## The voice agents

What [benchmark.md](../benchmark.md) says comes from these files. Everything ran on one Windows computer on 29 December 2026, and `interruptions.jsonl` on 3 January 2027.

| File | What it holds |
| --- | --- |
| `calls.jsonl` | The 55 trials with five calls at a time, one line each: nine contestants, and our own program from before the work on speed (`studio_before.exe`) |
| `start.jsonl` | The 70 trials that only start a program |
| `interruptions.jsonl` | The 63 trials of calls that are interrupted, see [Interruptions](../benchmark.md#interruptions) |
| `calls_while_waiting_for_quiet.jsonl` | The first try, which waited for a quiet computer. Not in the tables, except that its first line is the 0.25 % that benchmark.md mentions |
| `calls_at_normal_priority.jsonl` | Three trials without the raised priority. Not in the tables |
| `calls_livekit_refused.jsonl` | Two trials of LiveKit before its agent reported no load. One of them answered nothing. Not in the tables |
| `attempts.tsv` | What was tried to make our program faster, with the numbers before and after, and whether it was kept |
| `checks/` | What the checks printed for commit `646eed0` |

`node tools/bench/summary.mjs docs/benchmark/calls.jsonl` prints the medians and the ranges again, and the same for `start.jsonl`.

### Before and after

Our own program in the same trials. The median of five, or of ten for the start.

| | Before | After | Change |
| --- | ---: | ---: | ---: |
| CPU per call over WebSocket, % of a core | 0.49 | 0.41 | -17 % |
| CPU per call over WebRTC, % of a core | 1.34 | 0.54 | -60 % |
| Memory during five calls over WebSocket, MB | 6.8 | 2.1 | -68 % |
| Memory during five calls over WebRTC, MB | 7.5 | 2.8 | -63 % |
| Memory before the first call, MB | 0.67 | 0.60 | -10 % |
| Start, ms | 25 | 27 | none beyond the noise |

### How it was checked

- **The work was done.** A trial counts the questions, the answers and the time that speech was heard. All contestants answered all 75 questions. A trial in which a call fails is counted and left out of the medians. None failed.
- **The reason for a number was found before it was believed.** LiveKit once used very little processor time. It had answered no question: its agent reported the load of the whole computer, so its server gave it no calls.
- **Contestants took turns**, so that all of them met the same noise. Each line of `calls.jsonl` has how many processors other programs used (`other_cores`).
- **Our worst against their best.** Even then we use less than a tenth of the processor time over the same kind of connection.
- **Sound stayed right.** `checks/opus_vectors.txt` compares our Opus decoder with the official test vectors (RFC 8251). All 48 comparisons pass. The lowest quality is 56.5, and the official tool passes everything from 0 up.
- **Nothing broke.** `checks/check.txt` has the independence rules, the type check, the lint and the 968 Blood tests. `checks/e2e_1.txt` to `e2e_3.txt` are three runs of the 57 end-to-end tests, most of them in a real Chrome, while other programs used 4 to 15 processors.
- **Two reviewers who had not written the code** read it. One of them, a model from another company, calculated every number in the tables again from the raw files. Nothing that had to be fixed was left.

### What stayed open

- Once, in a run at full load, every attempt to save a flow failed from one moment on. It didn't happen again in 40 more runs, and the cause isn't known. See [todo.md](../todo.md).
- One test with Chrome over TCP failed once in a run that took three times as long as usual. It didn't happen again either.
- The programs' own logs weren't kept. Each trial writes over the one before.
- On a busy computer `meter.py` sometimes took a second for longer than it was when it turned cycles into processor time, and then a trial seemed to have cost too much. That was found and corrected after these trials. It met all contestants alike and is one reason for the wide ranges. Memory and time aren't touched by it.
