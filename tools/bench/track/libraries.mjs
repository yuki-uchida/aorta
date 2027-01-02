// What is tracked for each library: how to measure it, which numbers are kept, and whom it is compared with.
//
// `own` is our contestant, `load` the program that gives it work, and `bin` where the programs are in the work folder.
// `bench` runs a trial of each contestant in turn. It writes lines of JSON with `work`, the contestant as `echo` or
// `server`, the numbers, and `failed` if the trial doesn't count. `rivals` are names of folders in `home`, see rivals.mjs.
// `attempts` is the list of what was tried, with what was dropped and why.
// `paths` is what the contestant is made of: a commit that touches none of it changes no number.
// `runs` are the arguments of `bench` between FILE and the contestants, without the number of rounds. `prepare` is a
// script that runs once before them, with FILE and the contestants.
// A metric takes the field `of` from the trials of `work`. Where `work` is a list, a contestant gets it from the first of
// them that it did. Without `work` it is the size of the program. With `chart: false` it is only in the table.
// A rival may have several `builds` in its about.json, such as one for speed and one for size. Each metric takes the
// better one. A metric `with` another one takes the build that was better at that one, because the two belong together.

const PER_20_MS = 'µs per 20 ms';
const size = { key: 'size', title: 'Size of the program', unit: 'MB' };

export const LIBRARIES = {
  rtc: {
    title: 'rtc: WebRTC calls',
    about: 'Every program answers calls and sends back all audio and messages that they bring, over real sockets.',
    own: 'tools/bench/rtc/echo', paths: ['lib/rtc', 'lib/evloop', 'lib/web'],
    load: 'tools/bench/rtc/load', bench: 'rtc/bench.mjs', home: 'rtc/echoes', bin: 'rtc/bin',
    attempts: 'benchmark/attempts-rtc.tsv',
    runs: [['audio', 100, 5], ['data', 100, 5], ['bulk', 1, 3], ['connect', 4, 3]],
    metrics: [
      { key: 'audio', title: 'Audio, 100 calls', unit: 'µs of CPU per packet', work: 'audio', of: 'us_per_packet' },
      { key: 'data', title: 'Short messages, 100 calls', unit: 'µs of CPU per message', work: 'data', of: 'us_per_packet' },
      { key: 'bulk', title: 'Long messages', unit: 'ms of CPU per MB', work: 'bulk', of: 'ms_per_mb' },
      { key: 'connect', title: 'A new call', unit: 'ms of CPU', work: 'connect', of: 'ms_per_connection' },
      { key: 'memory', title: 'Memory in 100 calls', unit: 'MB', work: 'audio', of: 'busy_mb' },
      size,
    ],
    rivals: ['str0m', 'webrtc-rs', 'rustrtc', 'rtci', 'libpeer', 'libdatachannel', 'pion', 'aiortc', 'werift'],
  },
  turn: {
    title: 'rtc: TURN server',
    about: 'Every server relays between the same clients and peers, over UDP.',
    own: 'apps/turn', paths: ['lib/rtc', 'lib/evloop', 'apps/turn', 'apps/lines'],
    load: 'tools/bench/turn/load', bench: 'turn/bench.mjs', home: 'turn/servers', bin: 'turn/bin',
    attempts: 'benchmark/attempts-turn.tsv',
    runs: [['channel', 100, 5], ['indication', 100, 5], ['bulk', 100, 3], ['allocate', 100, 3], ['idle', 1000, 3]],
    metrics: [
      { key: 'channel', title: 'Audio over channels, 100 clients', unit: 'µs of CPU per packet', work: 'channel', of: 'us_per_packet' },
      { key: 'indication', title: 'Audio in indications, 100 clients', unit: 'µs of CPU per packet', work: 'indication', of: 'us_per_packet' },
      { key: 'bulk', title: 'As much as goes through', unit: 'ms of CPU per MB', work: 'bulk', of: 'ms_per_mb' },
      { key: 'lost', title: 'Lost in that', unit: '% of the packets', work: 'bulk', of: 'lost_percent', with: 'bulk', chart: false },
      { key: 'allocate', title: 'A new relay', unit: 'ms of CPU', work: 'allocate', of: 'ms_per_allocation' },
      { key: 'memory', title: 'Memory for one of 1000 relays', unit: 'KB', work: 'idle', of: 'kb_per_allocation' },
      size,
    ],
    rivals: ['coturn', 'violet', 'webrtc-rs', 'pion', 'node-turn'],
  },
  sound: {
    title: 'sound: codecs and sample rates',
    about: 'Every program does the same work on the same speech, 20 ms at a time, on one thread. The time is that of its fastest round by the clock, not processor time. Opus is encoded at 32 kbit/s from 16 kHz. libopus takes part with its cheapest setting, which writes what ours does. Its voice mode sounds better and costs several times as much, see [the quality](benchmark/sound.md).',
    attempts: 'benchmark/attempts-sound.tsv',
    own: 'tools/bench/codec/own', paths: ['lib/sound'],
    prepare: 'codec/prepare.mjs', bench: 'codec/bench.mjs', home: 'codec/rivals', bin: 'codec/bin',
    runs: [['all']],
    metrics: [
      { key: 'encode', title: 'Encode Opus', unit: PER_20_MS, work: 'opus_encode', of: 'us_per_frame' },
      { key: 'celt', title: 'Decode Opus, CELT', unit: PER_20_MS, work: 'opus_decode_celt', of: 'us_per_frame' },
      { key: 'silk', title: 'Decode Opus, SILK', unit: PER_20_MS, work: 'opus_decode_silk', of: 'us_per_frame' },
      { key: 'g722_encode', title: 'Encode G.722', unit: PER_20_MS, work: 'g722_encode', of: 'us_per_frame' },
      { key: 'g722_decode', title: 'Decode G.722', unit: PER_20_MS, work: 'g722_decode', of: 'us_per_frame' },
      { key: 'down', title: '48 kHz to 16 kHz', unit: PER_20_MS, work: 'resample_down', of: 'us_per_frame' },
      { key: 'up', title: '16 kHz to 48 kHz', unit: PER_20_MS, work: 'resample_up', of: 'us_per_frame' },
      { key: 'memory', title: 'Memory for Opus both ways', unit: 'KB', work: 'memory', of: 'kb_per_codec' },
    ],
    rivals: ['libopus', 'pion', 'soxr', 'speexdsp', 'rubato', 'spandsp'],
  },
  evloop: {
    title: 'evloop: the event loop',
    about: 'Every program is an echo server on 127.0.0.1 over TCP and UDP, under the same clients, and the CPU of all its threads counts. On Windows ours waits with WSAPoll, all that the standard library of Blood has, which looks at every socket each time. With 32 sockets or more it therefore asks for a pause of half a millisecond between two waits. That saves CPU, but the delay grows by a little more than the pause, so read the two together.',
    own: 'tools/bench/evloop/own', paths: ['lib/evloop'],
    load: 'tools/bench/evloop/load', bench: 'evloop/bench.mjs', home: 'evloop/rivals', bin: 'evloop/bin',
    runs: [['tcp', 100, 2], ['flood', 50, 2], ['udp', 100, 2], ['idle', 1000, 2]],
    metrics: [
      { key: 'tcp', title: 'Short messages, 100 connections', unit: 'µs of CPU per message', work: 'tcp', of: 'us_per_message' },
      { key: 'tcp_delay', title: 'Their delay, median', unit: 'µs', work: 'tcp', of: 'median_us', with: 'tcp' },
      { key: 'tcp_delay_99', title: 'Their delay, 99 %', unit: 'µs', work: 'tcp', of: 'p99_us', with: 'tcp' },
      { key: 'flood', title: 'As fast as they come back, 50 connections', unit: 'µs of CPU per message', work: 'flood', of: 'us_per_message' },
      { key: 'udp', title: 'Datagrams, 100 senders', unit: 'µs of CPU per datagram', work: 'udp', of: 'us_per_packet' },
      { key: 'memory', title: 'Memory for one of 1000 idle connections', unit: 'KB', work: 'idle', of: 'kb_per_connection' },
      size,
    ],
    rivals: ['libuv', 'tokio', 'tokio_multi', 'mio', 'go', 'node', 'asyncio'],
  },
  web: {
    title: 'web: HTTP and WebSocket',
    about: 'Every server answers the same requests with 1 KB and echoes the same WebSocket messages, over real sockets. Go serves on all processors, as does hyper in one of its settings, the others on one thread, and CPU is the sum of all threads. With 32 connections or more ours pauses for half a millisecond between two looks at them to save CPU on Windows, see evloop. That makes its answers later than those of the others, by more than the pause itself: read the CPU of a message together with its delay.',
    own: 'tools/bench/web/own', paths: ['lib/web', 'lib/evloop'],
    load: 'tools/bench/web/load', bench: 'web/bench.mjs', home: 'web/rivals', bin: 'web/bin',
    attempts: 'benchmark/attempts-web.tsv',
    runs: [['http', 50, 2], ['http_new', 8, 2], ['ws', 100, 3], ['idle', 1000, 2]],
    metrics: [
      { key: 'http', title: 'A request on a kept connection', unit: 'µs of CPU', work: 'http', of: 'us_per_request' },
      { key: 'http_new', title: 'A request on a new connection', unit: 'µs of CPU', work: 'http_new', of: 'us_per_request' },
      { key: 'ws', title: 'A WebSocket message of 640 bytes', unit: 'µs of CPU', work: 'ws', of: 'us_per_message' },
      { key: 'ws_delay', title: 'Its delay, median', unit: 'µs', work: 'ws', of: 'median_us', with: 'ws' },
      { key: 'idle', title: 'Memory for one of 1000 idle WebSockets', unit: 'KB', work: 'idle', of: 'kb_per_connection' },
      { key: 'memory', title: 'Memory with 100 busy WebSockets', unit: 'MB', work: 'ws', of: 'busy_mb' },
      { key: 'start', title: 'From start to the first answer', unit: 'ms', work: 'http', of: 'startup_ms' },
      size,
    ],
    rivals: ['hyper', 'go', 'node', 'uws', 'uvicorn'],
  },
  agent: {
    title: 'voice and studio: a whole voice agent',
    about: 'Every program takes the same calls, 5 at a time, and answers each question through the same speech recognition, language model and speech synthesis. Pipecat and LiveKit Agents also ran with a light setting, and the cheaper of the two counts. The light Pipecat hears speech by its loudness, as ours does, where the others use a neural network, and the light LiveKit Agents keeps one job waiting for a call instead of one for each processor. The LiveKit server that LiveKit Agents needs is not in its numbers. In calls of their own, one at a time, the caller speaks into an answer: how long that goes on, and when the next one comes. The others stop sooner there than by default, and TEN Framework only with changes of ours, see [how](benchmark.md#interruptions). [The report](benchmark.md) says more, and [here](benchmark/tracking.md#the-voice-agent) is what we found out about the memory of LiveKit Agents 1.6.5.',
    own: 'apps/studio', paths: ['lib', 'apps/studio', 'apps/call', 'apps/lines'],
    load: 'tools/bench/caller', bench: 'agents/bench.mjs', home: 'agents', bin: 'agent/bin',
    // The interruptions come first, because they refuse a build that has to be made again.
    runs: [['interrupt_websocket', 1], ['interrupt_webrtc', 1], ['websocket', 5], ['webrtc', 5]],
    metrics: [
      { key: 'webrtc', title: 'A call over WebRTC', unit: '% of a core', work: 'webrtc', of: 'cpu_per_call' },
      { key: 'websocket', title: 'A call over WebSocket', unit: '% of a core', work: 'websocket', of: 'cpu_per_call' },
      { key: 'memory_webrtc', title: 'Memory in 5 calls, WebRTC', unit: 'MB', work: 'webrtc', of: 'busy_mb' },
      { key: 'memory_websocket', title: 'Memory in 5 calls, WebSocket', unit: 'MB', work: 'websocket', of: 'busy_mb' },
      { key: 'idle', title: 'Memory while it waits', unit: 'MB', work: ['websocket', 'webrtc'], of: 'idle_mb' },
      { key: 'start', title: 'Start', unit: 'ms', work: ['websocket', 'webrtc'], of: 'startup_ms' },
      { key: 'delay_webrtc', title: 'Delay of the answer, WebRTC', unit: 'ms', work: 'webrtc', of: 'late_ms', with: 'webrtc' },
      { key: 'delay_websocket', title: 'Delay of the answer, WebSocket', unit: 'ms', work: 'websocket', of: 'late_ms', with: 'websocket' },
      { key: 'stop_webrtc', title: 'Stop when interrupted, WebRTC', unit: 'ms', work: 'interrupt_webrtc', of: 'stop_ms' },
      { key: 'stop_websocket', title: 'Stop when interrupted, WebSocket', unit: 'ms', work: 'interrupt_websocket', of: 'stop_ms' },
      { key: 'next_webrtc', title: 'Next answer after that, WebRTC', unit: 'ms', work: 'interrupt_webrtc', of: 'reanswer_ms', with: 'stop_webrtc' },
      { key: 'next_websocket', title: 'Next answer after that, WebSocket', unit: 'ms', work: 'interrupt_websocket', of: 'reanswer_ms', with: 'stop_websocket' },
      size,
    ],
    rivals: ['pipecat', 'livekit', 'ten'],
  },
};
