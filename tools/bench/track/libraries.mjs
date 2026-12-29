// What is tracked for each library: how to measure it, which numbers are kept, and whom it is compared with.
//
// `own` is our contestant, `load` the program that gives it work, and `bin` where the programs are in the work folder.
// `bench` runs a trial of each contestant in turn. It writes lines of JSON with `work`, the contestant as `echo` or
// `server`, the numbers, and `failed` if the trial doesn't count. `contestants` says how each one is started.
// `paths` is what the contestant is made of: a commit that touches none of it changes no number.
// `runs` are the arguments of `bench` between FILE and the contestants, without the number of rounds.
// A metric takes the field `of` from the trials of `work`. Without `work` it is the size of the program.
// A rival may have several builds, such as one for speed and one for size. Each metric takes the better one.

const size = { key: 'size', title: 'Size of the program', unit: 'MB' };

export const LIBRARIES = {
  rtc: {
    title: 'rtc: WebRTC calls',
    about: 'Every program answers calls and sends back all audio and messages that they bring, over real sockets.',
    own: 'tools/bench/rtc/echo', paths: ['lib/rtc', 'lib/evloop', 'lib/web'],
    load: 'tools/bench/rtc/load', bench: 'rtc/bench.mjs', contestants: 'rtc/echoes.mjs', bin: 'rtc/bin',
    runs: [['audio', 100, 5], ['data', 100, 5], ['bulk', 1, 3], ['connect', 4, 3]],
    metrics: [
      { key: 'audio', title: 'Audio, 100 calls', unit: 'µs of CPU per packet', work: 'audio', of: 'us_per_packet' },
      { key: 'data', title: 'Short messages, 100 calls', unit: 'µs of CPU per message', work: 'data', of: 'us_per_packet' },
      { key: 'bulk', title: 'Long messages', unit: 'ms of CPU per MB', work: 'bulk', of: 'ms_per_mb' },
      { key: 'connect', title: 'A new call', unit: 'ms of CPU', work: 'connect', of: 'ms_per_connection' },
      { key: 'memory', title: 'Memory in 100 calls', unit: 'MB', work: 'audio', of: 'busy_mb' },
      size,
    ],
    rivals: {
      str0m: ['str0m', 'str0m_small'], 'webrtc-rs': ['webrtc-rs', 'webrtc-rs_small'], libpeer: ['libpeer', 'libpeer_small'],
      libdatachannel: ['libdatachannel', 'libdatachannel_small'], Pion: ['pion'],
    },
  },
  turn: {
    title: 'rtc: TURN server',
    about: 'Every server relays between the same clients and peers, over UDP.',
    own: 'apps/turn', paths: ['lib/rtc', 'lib/evloop', 'apps/turn', 'apps/lines'],
    load: 'tools/bench/turn/load', bench: 'turn/bench.mjs', contestants: 'turn/servers.mjs', bin: 'turn/bin',
    runs: [['channel', 100, 5], ['indication', 100, 5], ['bulk', 100, 3], ['allocate', 100, 3], ['idle', 1000, 3]],
    metrics: [
      { key: 'channel', title: 'Audio over channels, 100 clients', unit: 'µs of CPU per packet', work: 'channel', of: 'us_per_packet' },
      { key: 'indication', title: 'Audio in indications, 100 clients', unit: 'µs of CPU per packet', work: 'indication', of: 'us_per_packet' },
      { key: 'bulk', title: 'As much as goes through', unit: 'ms of CPU per MB', work: 'bulk', of: 'ms_per_mb' },
      { key: 'allocate', title: 'A new relay', unit: 'ms of CPU', work: 'allocate', of: 'ms_per_allocation' },
      { key: 'memory', title: 'Memory for one of 1000 relays', unit: 'KB', work: 'idle', of: 'kb_per_allocation' },
      size,
    ],
    rivals: { coturn: ['coturn'], violet: ['violet', 'violet_small'], 'webrtc-rs': ['webrtc-rs'], Pion: ['pion', 'pion_4mb'] },
  },
};
