// node bench.mjs FILE WORK CALLS ROUNDS NAME@VERSION... : gives each contestant the same calls in turn, and adds a line of
// JSON per trial to FILE. WORK is websocket, webrtc, interrupt_websocket or interrupt_webrtc. A contestant that can't do
// WORK gets no trial. The names are those of the folders here, see `../rivals.mjs`, and `aorta@COMMIT` is our studio.
// `rounds` in ../metered.mjs says how they take turns. A trial that went wrong is written down as `failed`.
//
// The same calls for all: a caller asks a question every ten seconds (or interrupts reply A after 800 ms of playback in
// interrupt_* workloads), and speech recognition, the language model and speech synthesis are one local server that answers
// at once. Everything listens at 127.0.0.1, and so does all sound, except that LiveKit's server and clients need the
// address of a network card.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeInterruptPcm } from '../interrupt/audio.mjs';
import { CALL_DEADLINE_MS } from '../interrupt/protocol.mjs';
import { evaluateTrial, scoreObservations } from '../interrupt/scorer.mjs';
import { measuredBy, rounds as runRounds, untilFree } from '../metered.mjs';
import { contestantsOf } from '../rivals.mjs';
import { accepts, interruptTrial, QUESTIONS_PER_CALL, trial } from '../trial.mjs';
import { HERE, inWork } from '../work.mjs';
import { properties } from './ten/graphs.mjs';

const { buildOf, bytesOf, commandOf, aboutOf } = contestantsOf('agents', 'agent/bin');
const AI_PORT = 18000;
/** With more, the last call would begin too late for its questions. */
const MOST_CALLS = 16;
/** An answer is about two seconds of speech, and the end of the last ones may be cut off. */
const LEAST_HEARD_MS = 1500;
const LIVEKIT_SERVER = inWork('agent/bin/livekit-server.exe');
/** LiveKit is called with its own client, from the newest version that is measured. */
const LIVEKIT_CLIENT = inWork('agent/bin', `livekit@${Object.keys(aboutOf('livekit').releases).at(-1)}`, 'venv');
const WORKS = new Set(['websocket', 'webrtc', 'interrupt_websocket', 'interrupt_webrtc']);
const isInterrupt = (work) => work.startsWith('interrupt_');

const filesIn = (folder) => fs.readdirSync(folder).sort().map((name) => path.join(folder, name));
const existingFiles = (list) => list.filter((file) => fs.existsSync(file));

/** Rival adapter files that can escape `buildOf()` because they are imported or generated rather than named in argv. */
function rivalAdapterFiles() {
  return existingFiles([
    path.join(HERE, 'agents/pipecat/bot.py'),
    path.join(HERE, 'agents/pipecat/talk.py'),
    path.join(HERE, 'agents/pipecat/raw.py'),
    path.join(HERE, 'agents/pipecat/versions/1.4.0/raw.py'),
    path.join(HERE, 'agents/pipecat/versions/0.0.98/raw.py'),
    path.join(HERE, 'agents/pipecat/versions/0.0.98/talk.py'),
    path.join(HERE, 'agents/livekit/agent.py'),
    path.join(HERE, 'agents/livekit/session.py'),
    path.join(HERE, 'agents/livekit/versions/1.3.6/session.py'),
    path.join(HERE, 'agents/ten/graphs.mjs'),
    path.join(HERE, 'agents/ten/patch_interrupt.py'),
    path.join(HERE, 'agents/ten/bench_stt/extension.py'),
  ]);
}

/** The files that give the work. A RECORD has the hashes of all files of a Python package. */
function loadOf(work) {
  if (isInterrupt(work)) {
    const soundDir = inWork('agent/sound');
    const interruptSound = existingFiles([
      path.join(soundDir, 'ask.wav'),
      path.join(soundDir, 'barge.wav'),
      path.join(soundDir, 'interrupt_a.pcm'),
      path.join(soundDir, 'interrupt_b.pcm'),
      path.join(soundDir, 'interrupt_silence.pcm'),
      ...(work === 'interrupt_webrtc'
        ? [
            path.join(soundDir, 'interrupt_a.opus_packets'),
            path.join(soundDir, 'interrupt_b.opus_packets'),
            path.join(soundDir, 'interrupt_silence.opus_packets'),
          ]
        : []),
    ]);
    const files = [
      path.join(HERE, 'trial.mjs'),
      path.join(HERE, 'callers/flow.mjs'),
      ...filesIn(path.join(HERE, 'interrupt')),
      ...rivalAdapterFiles(),
      ...interruptSound,
    ];
    if (work === 'interrupt_websocket') return files;
    files.push(inWork('agent/bin/load.exe'));
    if (!fs.existsSync(LIVEKIT_CLIENT)) return files;
    const packages = filesIn(path.join(LIVEKIT_CLIENT, 'Lib/site-packages')).filter((name) => /livekit[^\\/]*\.dist-info$/.test(name));
    return [...files, LIVEKIT_SERVER, ...packages.map((name) => path.join(name, 'RECORD'))];
  }
  const files = [path.join(HERE, 'trial.mjs'), ...filesIn(path.join(HERE, 'callers')), ...filesIn(inWork('agent/sound'))];
  if (work === 'websocket') return files;
  files.push(inWork('agent/bin/load.exe'));
  if (!fs.existsSync(LIVEKIT_CLIENT)) return files;
  const packages = filesIn(path.join(LIVEKIT_CLIENT, 'Lib/site-packages')).filter((name) => /livekit[^\\/]*\.dist-info$/.test(name));
  return [...files, LIVEKIT_SERVER, ...packages.map((name) => path.join(name, 'RECORD'))];
}

/** LiveKit's server wants an address of a real network card, even when both ends are on this computer. */
function serverConfig(key, secret) {
  const { address } = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal);
  const ip = process.env.BENCH_IP ?? address;
  return JSON.stringify({
    port: 17880,
    bind_addresses: ['127.0.0.1'],
    rtc: { udp_port: 17882, tcp_port: 17881, use_external_ip: false, node_ip: ip, ips: { includes: [`${ip}/32`] }, stun_servers: [] },
    keys: { [key]: secret },
    logging: { level: 'error' },
  });
}

/** Binary or JSON messages over one WebSocket for each call, or a `caller` process for each call over WebRTC. */
const callers = (program, kind, url) => (calls, seconds) => ['node', `callers/${program}.mjs`, kind, url, String(calls), String(seconds)];
const interruptCallers = (program, kind, url) => (calls) => ['node', `interrupt/${program}.mjs`, kind, url, String(calls), inWork('agent/sound')];

// What each contestant needs for each kind of WORK, beside what its command.json says.
const WAYS = {
  aorta: {
    websocket: () => ({ port: 18200, callers: callers('websocket', 'aorta', 'ws://127.0.0.1:18200/api/talk') }),
    webrtc: () => ({ port: 18200, callers: callers('webrtc', 'aorta', 'http://127.0.0.1:18200') }),
    interrupt_websocket: () => ({ port: 18200, callers: interruptCallers('websocket', 'aorta', 'ws://127.0.0.1:18200/api/talk') }),
    interrupt_webrtc: () => ({ port: 18200, callers: interruptCallers('webrtc', 'aorta', 'http://127.0.0.1:18200') }),
  },
  pipecat: {
    websocket: () => ({ port: 18100, callers: callers('websocket', 'pipecat', 'ws://127.0.0.1:18100/ws') }),
    webrtc: () => ({ port: 18100, env: { RTC: '1' }, callers: callers('webrtc', 'pipecat', 'http://127.0.0.1:18100') }),
    interrupt_websocket: () => ({ port: 18100, env: { INTERRUPT: '1' }, callers: interruptCallers('websocket', 'pipecat', 'ws://127.0.0.1:18100/ws') }),
    interrupt_webrtc: () => ({ port: 18100, env: { RTC: '1', INTERRUPT: '1' }, callers: interruptCallers('webrtc', 'pipecat', 'http://127.0.0.1:18100') }),
  },
  livekit: {
    webrtc(command) {
      const config = inWork('agent/livekit.yaml');
      const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = command.env;
      return {
        ready: /registered worker/,
        prepare: () => fs.writeFileSync(config, serverConfig(key, secret)),
        server: [LIVEKIT_SERVER, '--config', config],
        callers: (calls, seconds) => [path.join(LIVEKIT_CLIENT, 'Scripts/python.exe'), 'callers/livekit_rooms.py', url, String(calls), String(seconds)],
        callerEnv: { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, BENCH_SOUND: inWork('agent/sound') },
      };
    },
    interrupt_webrtc(command) {
      const config = inWork('agent/livekit.yaml');
      const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = command.env;
      const seconds = String(Math.ceil(CALL_DEADLINE_MS / 1000));
      return {
        ready: /registered worker/,
        env: { INTERRUPT: '1' },
        prepare: () => fs.writeFileSync(config, serverConfig(key, secret)),
        server: [LIVEKIT_SERVER, '--config', config],
        callers: (calls) => [path.join(LIVEKIT_CLIENT, 'Scripts/python.exe'), 'interrupt/livekit_rooms.py', url, String(calls), seconds],
        callerEnv: { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, BENCH_SOUND: inWork('agent/sound') },
        traceSampleRate: 48000,
      };
    },
  },
  ten: {
    websocket(command, files) {
      const app = path.join(files, 'app');
      return {
        cwd: app,
        port: 19000,
        // Its WebSocket extension takes one caller, so there is one graph for each call, at ports from 19000 on.
        prepare: (calls) => fs.writeFileSync(path.join(app, 'property.json'), properties(calls, 19000, `http://127.0.0.1:${AI_PORT}/v1`)),
        callers: callers('websocket', 'ten', 'ws://127.0.0.1:PORT'),
      };
    },
    interrupt_websocket(command, files) {
      const app = path.join(files, 'app');
      return {
        cwd: app,
        port: 19000,
        prepare: (calls) =>
          fs.writeFileSync(path.join(app, 'property.json'), properties(calls, 19000, `http://127.0.0.1:${AI_PORT}/v1`, { interrupt: true })),
        callers: interruptCallers('websocket', 'ten', 'ws://127.0.0.1:PORT'),
      };
    },
  },
};

/** "pipecat_light@1.19.0" is Pipecat. */
const waysOf = (label) => WAYS[label.split('@')[0].replace(/_light$/, '')];

function contestant(label, work) {
  const command = commandOf(label, 0);
  const way = waysOf(label)[work](command, inWork('agent/bin', label.replace(/_light@/, '@')));
  // The port is part of a command, so it is made again with the right one.
  const { run, env } = commandOf(label, way.port);
  return { cwd: HERE, ...way, label, run, env: { ...env, ...way.env }, log: inWork('agent/logs', `${label}_${work}.log`) };
}

/** Records what the callers say and what the speech synthesis returns, once, with Windows' own voice. */
function record(work) {
  const sound = inWork('agent/sound');
  const run = (program, ...args) => execFileSync(program, args, { cwd: HERE, stdio: 'inherit' });
  if (!fs.existsSync(path.join(sound, 'mic.opus_packets')) || (isInterrupt(work) && !fs.existsSync(path.join(sound, 'barge.wav')))) {
    fs.mkdirSync(sound, { recursive: true });
    run('powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'sound/speak.ps1', sound);
    if (!fs.existsSync(path.join(sound, 'mic.opus_packets'))) {
      run('node', 'sound/microphone.mjs');
      run('uv', 'run', '--quiet', '--no-project', '--python', '3.12', '--with', 'av==19.1.0', '--with', 'numpy', 'python', '-I', 'sound/packets.py', sound);
    }
  }
  if (isInterrupt(work)) {
    if (!fs.existsSync(path.join(sound, 'interrupt_b.pcm'))) writeInterruptPcm(sound);
    if (work === 'interrupt_webrtc' && !fs.existsSync(path.join(sound, 'interrupt_b.opus_packets'))) {
      run('uv', 'run', '--quiet', '--no-project', '--python', '3.12', '--with', 'av==19.1.0', '--with', 'numpy', 'python', '-I', 'interrupt/packets.py', sound);
    }
  }
}

/** What went wrong: a trial that didn't answer every question, or not in full, didn't do its work. */
function failure(row, calls) {
  if (row.errors.length) return row.errors.join('; ');
  const wanted = calls * QUESTIONS_PER_CALL;
  if (row.asked < wanted) return `the calls began too late for ${wanted - row.asked} of ${wanted} questions`;
  if (row.answered < row.asked) return `${row.asked - row.answered} of ${row.asked} questions got no answer`;
  if (row.heard_ms < row.answered * LEAST_HEARD_MS) return `only ${row.heard_ms} ms of speech in ${row.answered} answers`;
  return undefined;
}

async function one(row) {
  const { server: label, work, calls } = row;
  try {
    const how = contestant(label, work);
    for (const port of [AI_PORT, how.port ?? 17880]) await untilFree(port, async () => !(await accepts(port)));
    if (isInterrupt(work)) {
      const sound = inWork('agent/sound');
      const { callerResult, aiStats, ...meta } = await interruptTrial(
        how,
        calls,
        ['node', 'interrupt/fake_ai.mjs', String(AI_PORT), sound],
        `http://127.0.0.1:${AI_PORT}/_bench/stats`,
      );
      const summaries = callerResult.traces
        ? callerResult.traces.map((trace) =>
            scoreObservations({
              sampleRate: how.traceSampleRate ?? 16000,
              prebufferMs: 0,
              triggerAtMs: trace.trigger_ms,
              interruptEndAtMs: trace.interrupt_end_ms,
              frames: trace.frames ?? [],
              endAtMs: trace.end_ms,
              lostPackets: trace.lost ?? 0,
              disconnectError: trace.error || null,
            }),
          )
        : (callerResult.calls ?? []);
      const verdict = evaluateTrial(summaries, aiStats, calls, callerResult.errors ?? []);
      Object.assign(row, meta, verdict);
      return row;
    }
    const { errors, ...found } = await trial(how, calls, ['node', 'callers/fake_ai.mjs', String(AI_PORT)]);
    Object.assign(row, found);
    const failed = failure({ errors, ...found }, calls);
    if (failed) row.failed = failed;
  } catch (error) {
    row.failed = error.message;
  }
  return row;
}

function summarize(row) {
  if (row.failed) return [row.server, row.failed];
  if (isInterrupt(row.work)) {
    const flush = Number.isFinite(row.flush_ms) ? `, ${Math.round(row.flush_ms)} ms flush` : '';
    const queued = Number.isFinite(row.queued_ms_at_interrupt) ? `, ${Math.round(row.queued_ms_at_interrupt)} ms queued` : '';
    return [row.server, `${Math.round(row.stop_ms)} ms stop${flush}${queued}, ${row.interrupted}/${row.attempted}`];
  }
  return [
    row.server,
    `${row.cpu_per_call.toFixed(3)} % per call, ${row.busy_mb.toFixed(1)} MB, ${Math.round(row.startup_ms)} ms start, ${row.answered}/${row.asked}`,
  ];
}

const [file, work, callsText, roundsText, ...names] = process.argv.slice(2);
const [calls, rounds] = [Number(callsText), Number(roundsText)];
if (!WORKS.has(work)) throw new Error(`WORK is websocket, webrtc, interrupt_websocket or interrupt_webrtc, not ${work}`);
if (!(calls >= 1 && calls <= MOST_CALLS)) throw new Error(`CALLS is 1 to ${MOST_CALLS}, not ${callsText}`);
fs.mkdirSync(inWork('agent/logs'), { recursive: true });
fs.mkdirSync(inWork('agent/flows'), { recursive: true });
record(work);
const begin = (label) => ({ server: label, build: buildOf(label, 0), size_bytes: bytesOf(label), work, calls, measured_by: measuredBy(...loadOf(work)) });
await runRounds(file, rounds, names.filter((name) => waysOf(name)[work]), begin, one, summarize);
process.exit(0);
