# Benchmark

Our studio against Pipecat, LiveKit Agents and TEN Framework, on 29 December 2026: how long each takes to start, and how much memory and processor time it needs while it waits and while it talks. The computer has an Intel Core i7-10700F, 32 GB of memory and Windows 11. [benchmark/](benchmark/README.md) has every trial, what was tried to get here, and how it was checked.

## Results

Each number is the median, with the lowest and the highest in brackets.

**During five calls at a time.** Five trials each. All of them answered all 75 questions.

| Over | | CPU per call, % | Memory, MB | Peak commit, MB | Answer after, ms |
| --- | --- | ---: | ---: | ---: | ---: |
| WebSocket | aortum | 0.41 (0.34 to 0.44) | 2.1 (2.0 to 2.2) | 4.9 (4.9 to 5.0) | 606 (602 to 608) |
| WebSocket | Pipecat | 8.07 (7.41 to 8.52) | 172.2 (171.9 to 172.9) | 663.8 (663.5 to 664.7) | 704 (701 to 714) |
| WebSocket | Pipecat, light | 5.78 (5.02 to 6.62) | 101.6 (101.3 to 101.7) | 585.9 (585.5 to 586.0) | 659 (643 to 666) |
| WebSocket | TEN Framework | 6.00 (4.85 to 7.07) | 120.2 (119.6 to 120.9) | 610.7 (610.1 to 611.6) | 657 (648 to 666) |
| WebRTC | aortum | 0.54 (0.41 to 0.56) | 2.8 (2.7 to 2.9) | 5.8 (5.7 to 6.2) | 625 (624 to 629) |
| WebRTC | Pipecat | 18.09 (17.71 to 20.06) | 206.1 (205.6 to 206.8) | 710.8 (710.3 to 711.6) | 888 (881 to 926) |
| WebRTC | Pipecat, light | 15.64 (14.74 to 17.68) | 136.1 (135.9 to 136.5) | 633.2 (633.0 to 633.8) | 825 (819 to 871) |
| WebRTC | LiveKit Agents | 19.04 (18.80 to 20.12) | 492.9 (491.8 to 495.0) | 1023.9 (1022.7 to 1026.6) | 940 (878 to 1103) |
| WebRTC | LiveKit Agents, light | 15.81 (13.59 to 18.03) | 487.6 (484.8 to 489.2) | 1017.3 (1014.9 to 1018.4) | 849 (839 to 1052) |

**Before the first call.** Ten trials each for the start, and five for memory and CPU.

| | Start, ms | Memory, MB | CPU, % |
| --- | ---: | ---: | ---: |
| aortum | 27 (16 to 570) | 0.6 | 0.001 |
| Pipecat, WebSocket | 4217 (2628 to 4910) | 88.6 (88.5 to 88.8) | 0.117 (0.112 to 0.133) |
| Pipecat, WebRTC | 3888 (3004 to 6035) | 99.7 (99.3 to 99.9) | 0.127 (0.124 to 0.133) |
| TEN Framework | 2808 (2001 to 4446) | 112.3 (111.4 to 112.8) | 0.000 |
| LiveKit Agents | 6625 (4338 to 12176) | 438.5 (438.0 to 438.7) | 5.671 (4.145 to 5.950) |
| LiveKit Agents, light | 6840 (4480 to 7996) | 433.1 (433.1 to 433.2) | 1.159 (1.091 to 1.240) |

- **CPU** is a share of one core. 100 % is one core that does nothing else.
- **Memory** is the private working set of all the contestant's processes: what they keep in RAM and share with nobody. **Peak commit** is the most that they ever asked Windows for, used or not.
- **Start** is the time from starting the program until it accepts a connection, or until LiveKit's agent has registered with its server.
- **Answer after** is the time from the end of the caller's question until the caller hears the answer. Every contestant waits for 600 ms of silence first, and the AI services answer at once, so what is above 600 ms is the contestant's own delay.

aortum was ahead in every one of these numbers but one: TEN uses no processor time at all while it waits. Ours is the end of the connection that the benchmark opens to see whether it has started. Left alone, aortum uses none either.

- A call over WebSocket took about a fourteenth of the processor time of the next best, "Pipecat, light". A call over WebRTC took about a twenty-ninth of that of "Pipecat, light" and "LiveKit Agents, light".
- It got by with about a fiftieth of the memory during calls, and with less than a hundredth before.
- It started about a hundred times as fast as TEN, the next best.

**Other programs kept the computer busy.** They used 5 to 16 of its 16 logical processors, 13 in the median trial. So the contestants took turns, and everything that belongs to the benchmark ran at the priority "above normal", ahead of those programs. Processor time, starts and answers still take longer than on a quiet computer, where an earlier trial gave 0.25 % for our call over WebSocket instead of 0.41 %. The differences are much larger than that: our worst trial used less than a tenth of the processor time of anybody else's best over the same kind of connection. Memory hardly changed with the load.

**Measured again on a quiet computer**, in the night to 31 December, with older versions of everyone too: [performance.md](performance.md) has those numbers. Everybody took less processor time than above. A call over WebSocket took 0.25 % with aortum, 3.16 % with TEN and 3.37 % with "Pipecat, light". A call over WebRTC took 0.35 % with aortum, 8.13 % with "Pipecat, light" and 9.60 % with "LiveKit Agents, light". So the next best takes 13 times as much over WebSocket and 23 times as much over WebRTC, a little less than the busy computer made it seem. Memory and delay tell the same story as above.

## The same work for everyone

A caller asks "I would like to book a table for two this evening", listens to the answer and asks again, once every ten seconds. The calls start evenly spread over those ten seconds. For each question the contestant detects the end of speech, sends the recording to speech recognition, the text to a language model and the reply to speech synthesis, and plays about four seconds of speech. The three services are one small local server that speaks OpenAI's API and is not measured.

| | Version | Speech detection | Settings |
| --- | --- | --- | --- |
| aortum | `apps/studio` of this commit | loudness against the noise of the room | a flow with one `model` node |
| Pipecat | 1.19.0, aiortc 1.18.0, Python 3.12 | Silero, a neural network | a turn ends after 600 ms of silence |
| Pipecat, light | the same | loudness alone, in NumPy | the same |
| TEN Framework | 0.11.77, Python 3.10 | TEN VAD, a neural network | one thread for all extensions of a call |
| LiveKit Agents | 1.9.7, Python 3.12, server 1.14.1 | Silero | its own number of jobs that wait for a call, one per processor, here 16 |
| LiveKit Agents, light | the same | the same | one job waits for a call |

Where a framework has a choice, it got the one that costs it less: raw samples over WebSocket for Pipecat, logs only for warnings, `python -O`, no turn-detection model, no recording and no telemetry. Pipecat sends its default of 40 ms of speech at a time over WebSocket. We send 20 ms, which costs us more.

## What to keep in mind

- **Speech detection is not equal.** Ours is a small formula and theirs are neural networks, which tell speech from noise better. "Pipecat, light" shows what Pipecat costs without one.
- **Everything ran on Windows.** Python has a faster event loop, uvloop, on Linux only. LiveKit runs each job as a thread on Windows and as a process on Linux, where it needs more memory.
- **LiveKit's agent needs a LiveKit server.** The server's processor time and memory are not in the table. The other contestants answer the caller themselves.
- **LiveKit's agent reports no load.** By default it reports how busy the whole computer is, and its server then gave it no calls while other programs used all processors.
- **TEN gets all calls when it starts.** Its WebSocket extension takes one caller, so the app starts five graphs at once, which adds to its memory while it waits. The trials for the start use one graph.
- **TEN's audio is larger on the wire.** Its WebSocket extension takes and sends Base64 in JSON, and its answers have 24 kHz. Over WebSocket, Pipecat and we use plain bytes at 16 kHz.
- **We corrected TEN's speech detector.** Its extension takes 16 ms of every 20 ms that arrive and so falls behind by 12 seconds a minute. Our copy takes everything that has arrived. Without that change it answers later and later.
- **The frameworks do more than we do.** They have dozens of AI services, telephony, video and tools that we don't have. This only compares the part that all of them share.
- Five calls are few. Pipecat, TEN and we use one core at most for a loop, so none of these numbers says how many calls a computer takes.

## Where our time goes

For each 20 ms of a call over WebRTC, on one core of a quiet computer: 11 µs to decode Opus, 1 µs to detect speech and 18 µs to encode Opus. That is 0.15 % of a core. The rest goes to the network: datagrams, encryption and system calls.

## Repeat it

You need Windows 11 with Git Bash, Node 24, [uv](https://docs.astral.sh/uv/), Blood 0.0.25 and the English voice "Microsoft Zira Desktop". The three frameworks in three versions each take about 4 GB in `tools/bench/work`. Set `BENCH_WORK` to put it elsewhere.

```sh
cd tools/bench
work=${BENCH_WORK:-$PWD/work}
export BENCH_PYTHON=$(uv python find 3.12)
for v in 0.0.98 1.4.0 1.19.0; do sh agents/pipecat/build.sh $work/agent/work/pipecat $v; done
for v in 1.3.6 1.6.5 1.9.7; do sh agents/livekit/build.sh $work/agent/work/livekit $v; done
for v in 0.11.44 0.11.66 0.11.77; do sh agents/ten/build.sh $work/agent/work/ten $v; done
"$BENCH_PYTHON" raised.py node track.mjs run agent  # measures and draws, see benchmark/tracking.md
node agents/bench.mjs calls.jsonl webrtc 5 1 pipecat@1.19.0 livekit@1.9.7     # one trial of each, without the history
```

`agents/bench.mjs` gives the contestants their calls in turn, and each folder of `agents` says how one of them is built and started. Each trial starts a contestant, lets it wait, and then makes the calls, so that one line has the start, the waiting and the talking. A trial that left a question without an answer is `failed` and made again. `raised.py` runs everything at the priority "above normal". `meter.py` starts a contestant in a Windows job object and counts the processor cycles and the memory of all its processes. Other systems need another `meter.py`.

The numbers above are from the first run of this benchmark, whose raw lines `node summary.mjs ../../docs/benchmark/calls.jsonl` prints again.

`stages` times only the audio processing:

```sh
blood run --release stages.main -- tools/bench/work/agent/sound/mic.opus_packets
```

## Interruptions

How long does a caller go on hearing the assistant after starting to speak? `interrupt_websocket` and `interrupt_webrtc` measure that, apart from the numbers above.

A caller asks a question, listens to the answer for 800 ms and then speaks into it for about four seconds. The answer is a tone of eight seconds, and the answer to the interruption is another tone, so what the caller hears of each can't be mistaken. The callers only write down what they hear and when. [`interrupt/score.mjs`](../tools/bench/interrupt/score.mjs) makes the numbers from that, the same way for everyone:

- **Stops after** (`stop_ms`) is the time from the first 20 ms of the caller's voice until the last sound of the old answer.
- **Told to stop after** (`flush_ms`) is the time until the page is told to drop the sound that it has stored. Only WebSocket has that.
- **Answer after** (`reanswer_ms`) is the time from the end of the interruption until the next answer is heard.

A call fails if the old answer was over before the interruption, if it is still heard when the caller has finished, or if the next answer doesn't come. So an assistant that only stops once it has the whole transcript doesn't count as one that can be interrupted.

One call at a time, on the same computer on 3 January 2027, in ms. Each number is the median of five trials, with the lowest and the highest in brackets.

| Over | | Stops after | Told to stop after | Answer after |
| --- | --- | ---: | ---: | ---: |
| WebSocket | aortum | 77 (70 to 82) | 75 (74 to 80) | 669 (655 to 677) |
| WebSocket | Pipecat | 106 (95 to 135) | 105 (92 to 136) | 688 (659 to 700) |
| WebSocket | Pipecat, light | 81 (79 to 89) | 78 (76 to 85) | 642 (621 to 645) |
| WebSocket | TEN Framework | 99 (86 to 102) | 102 (89 to 104) | 679 (670 to 683) |
| WebRTC | aortum | 94 (79 to 98) | | 627 (611 to 638) |
| WebRTC | Pipecat | 254 (235 to 293) | | 850 (801 to 853) |
| WebRTC | Pipecat, light | 252 (244 to 277) | | 788 (783 to 798) |
| WebRTC | LiveKit Agents | 369 (349 to 410) | | 878 (835 to 947) |
| WebRTC | LiveKit Agents, light | 363 (335 to 381) | | 872 (864 to 903) |

- **Over WebSocket, aortum and "Pipecat, light" stop equally fast.** The 4 ms between them are less than the 10 ms steps of the scoring. "Pipecat, light" gives the next answer 27 ms sooner than aortum.
- **Over WebRTC, aortum stops first**, 158 ms before the next best. A look inside Pipecat and LiveKit showed that the caller's voice reaches their detectors 80 to 118 ms late there, and that sound which they have already handed over plays on.

None of the 63 trials failed. [interruptions.jsonl](benchmark/interruptions.jsonl) has them all. A trial during which other programs kept more than four processors busy was made again, and the five with the least of that count. In those, other programs used 0.6 to 3.7 processors. The studio was the one of commit `46339e0`, and Pipecat had aiortc 1.17.2.

What to keep in mind here:

- **WebSocket and WebRTC can't be compared with each other.** Over WebSocket the page has to store sound, and the benchmark begins to play after 60 ms, as our page does, but stores without a limit, which helps whoever sends a whole answer at once. Over WebRTC it takes each packet as heard when it arrives, without the buffer of a browser. So packets that come together count as heard together, which helps whoever sends them in bursts. LiveKit's own client smooths the sound before we get it, and that time is in LiveKit's numbers.
- **Everyone notices a voice after about 100 ms.** That is our setting and the one that Pipecat and TEN have here.
- **LiveKit and Pipecat are faster here than by default.** LiveKit stops after 500 ms of voice, and hears nothing in the first three seconds of its speech, while it learns to cancel the echo. There is no echo here, so it got 100 ms and no such time. Pipecat with Silero also waits until a smoothed volume is high enough, which took about 130 ms more in a trial on a Mac, and we turned that off.
- **TEN got help.** Its assistant stops at the first words of a transcript, which our speech service sends only at the end. Here it gets some as soon as its detector hears a voice, earlier than any real service could send them. Its example also tells Agora's extension to drop the sound, and our copy tells the one for WebSocket, in which we repaired the line that passes this on to the page. Without these changes TEN's answers can't be interrupted over WebSocket.
- **Pipecat got a message.** Its format for raw samples is ours, and it now tells the page to drop its sound, as Pipecat's own formats do.
- **The voice is clean.** One recording without noise or echo suits aortum and "Pipecat, light", which go by loudness, better than it suits the neural networks.
- No microphone, loudspeaker, echo or real network is part of this. Only the newest version of each framework is measured.

The benchmark refuses builds of the frameworks that are older than it. It also needs our studio and the caller:

```sh
blood build ../../apps/studio --release --opt s --lto full -o $work/agent/bin/aorta@COMMIT.exe
blood build caller --release -o $work/agent/bin/load.exe
node agents/bench.mjs interruptions.jsonl interrupt_websocket 1 5 aorta@COMMIT pipecat@1.19.0 pipecat_light@1.19.0 ten@0.11.77
node agents/bench.mjs interruptions.jsonl interrupt_webrtc 1 5 aorta@COMMIT pipecat@1.19.0 pipecat_light@1.19.0 livekit@1.9.7 livekit_light@1.9.7
node --test interrupt/*.test.mjs  # checks the scoring and a call over WebSocket, on any system
```
