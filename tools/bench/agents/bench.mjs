// node bench.mjs FILE WORK CALLS ROUNDS NAME@VERSION... : gives each contestant the same calls in turn, and adds a line of
// JSON per trial to FILE. WORK is websocket, webrtc, interrupt_websocket or interrupt_webrtc. A contestant that can't do WORK
// gets no trial. The names are those of the folders here, see `../rivals.mjs`, and `aorta@COMMIT` is our studio. `rounds` in
// ../metered.mjs says how they take turns. A trial that went wrong is written down as `failed`.
//
// The same calls for all: a caller asks a question every ten seconds, and speech recognition, the language model and speech
// synthesis are one local server that answers at once. Everything listens at 127.0.0.1, and so does all sound, except that
// LiveKit's server and clients need the address of a network card. With interrupt_, each caller speaks into the first answer,
// and what counts is how long it goes on, see ../interrupt/score.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SOUND as BARGE, writeMicrophone } from '../interrupt/microphone.mjs';
import { CALL_S, SAID_B } from '../interrupt/protocol.mjs';
import { verdict } from '../interrupt/score.mjs';
import { measuredBy, rounds as runRounds, untilFree } from '../metered.mjs';
import { contestantsOf } from '../rivals.mjs';
import { accepts, calling, QUESTIONS_PER_CALL, trial, use } from '../trial.mjs';
import { HERE, inWork } from '../work.mjs';
import { properties } from './ten/graphs.mjs';

const [file, work, callsText, roundsText, ...names] = process.argv.slice(2);
if (!/^(interrupt_)?(websocket|webrtc)$/.test(work)) throw new Error(`WORK is websocket or webrtc, or interrupt_ before one of them, not ${work}`);
const transport = work.replace('interrupt_', '');
const interrupts = transport !== work;
/** Where the programs are that call, and what they say. */
const PROGRAMS = interrupts ? 'interrupt' : 'callers';
const SOUND = interrupts ? BARGE : 'agent/sound';

const { buildOf, bytesOf, commandOf, aboutOf } = contestantsOf('agents', 'agent/bin');
const AI_PORT = 18000;
/** With more, the last call would begin too late for its questions. */
const MOST_CALLS = 16;
/** An answer is about two seconds of speech, and the end of the last ones may be cut off. */
const LEAST_HEARD_MS = 1500;
const LIVEKIT_SERVER = inWork('agent/bin/livekit-server.exe');
/** LiveKit is called with its own client, from the newest version that is measured. */
const LIVEKIT_CLIENT = inWork('agent/bin', `livekit@${Object.keys(aboutOf('livekit').releases).at(-1)}`, 'venv');

const filesIn = (folder) => fs.readdirSync(folder).sort().map((name) => path.join(folder, name));

/** The files that give the work. A RECORD has the hashes of all files of a Python package. */
function load() {
  const folders = new Set([path.join(HERE, 'callers'), path.join(HERE, PROGRAMS), inWork('agent/sound'), inWork(SOUND)]);
  const files = [path.join(HERE, 'trial.mjs'), ...[...folders].flatMap(filesIn)];
  if (transport === 'websocket') return files;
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
const callers = (program, kind, url) => (calls, seconds) => ['node', `${PROGRAMS}/${program}.mjs`, kind, url, String(calls), String(seconds)];

// What each contestant needs for each kind of WORK, beside what its command.json says.
const WAYS = {
  aorta: {
    websocket: () => ({ port: 18200, callers: callers('websocket', 'aorta', 'ws://127.0.0.1:18200/api/talk') }),
    webrtc: () => ({ port: 18200, callers: callers('webrtc', 'aorta', 'http://127.0.0.1:18200') }),
  },
  pipecat: {
    websocket: () => ({ port: 18100, callers: callers('websocket', 'pipecat', 'ws://127.0.0.1:18100/ws') }),
    webrtc: () => ({ port: 18100, env: { RTC: '1' }, callers: callers('webrtc', 'pipecat', 'http://127.0.0.1:18100') }),
  },
  livekit: {
    webrtc(command) {
      const config = inWork('agent/livekit.yaml');
      const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = command.env;
      return {
        ready: /registered worker/,
        prepare: () => fs.writeFileSync(config, serverConfig(key, secret)),
        server: [LIVEKIT_SERVER, '--config', config],
        callers: (calls, seconds) => [path.join(LIVEKIT_CLIENT, 'Scripts/python.exe'), `${PROGRAMS}/livekit_rooms.py`, url, String(calls), String(seconds)],
        callerEnv: { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, BENCH_SOUND: inWork(SOUND) },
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
  },
};

/** "pipecat_light@1.19.0" is Pipecat. */
const waysOf = (label) => WAYS[label.split('@')[0].replace(/_light$/, '')];

/** The part of each rival that INTERRUPT=1 changes, here and in its build. */
const ADAPTERS = {
  pipecat: ['pipecat/raw.py', 'raw.py'],
  livekit: ['livekit/session.py', 'session.py'],
  ten: ['ten/bench_stt/extension.py', 'app/ten_packages/extension/bench_stt/extension.py'],
};

/** An older build or version would ignore INTERRUPT=1, and look slow for it. */
function checkAdapter(label, files) {
  const adapter = ADAPTERS[label.split(/_light@|@/)[0]];
  if (!adapter) return;
  const [ours, built] = [path.join(HERE, 'agents', adapter[0]), path.join(files, adapter[1])];
  if (!fs.readFileSync(ours).equals(fs.readFileSync(built))) throw new Error(`${built} can't be interrupted, build ${label} again`);
}

function contestant(label) {
  const command = commandOf(label, 0);
  const files = inWork('agent/bin', label.replace(/_light@/, '@'));
  if (interrupts) checkAdapter(label, files);
  const way = waysOf(label)[transport](command, files);
  // The port is part of a command, so it is made again with the right one.
  const { run, env } = commandOf(label, way.port);
  return { cwd: HERE, ...way, label, run, env: { ...env, ...way.env, ...(interrupts && { INTERRUPT: '1' }) }, log: inWork('agent/logs', `${label}_${work}.log`) };
}

const run = (program, ...args) => execFileSync(program, args, { cwd: HERE, stdio: 'inherit' });

/**
 * Records what the callers say and what the speech synthesis returns, once, with Windows' own voice. `barge` is what an
 * interrupting caller says, and nothing for the others.
 */
function record(folder, writePcm, ...barge) {
  const sound = inWork(folder);
  if (fs.existsSync(path.join(sound, 'mic.opus_packets'))) return;
  fs.mkdirSync(sound, { recursive: true });
  run('powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'sound/speak.ps1', sound, ...barge);
  writePcm();
  run('uv', 'run', '--quiet', '--no-project', '--python', '3.12', '--with', 'av==19.1.0', '--with', 'numpy', 'python', '-I', 'sound/packets.py', sound);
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
  const { server: label, calls } = row;
  try {
    const how = contestant(label);
    for (const port of [AI_PORT, how.port ?? 17880]) await untilFree(port, async () => !(await accepts(port)));
    const ai = ['node', `${PROGRAMS}/fake_ai.mjs`, String(AI_PORT)];
    if (interrupts) {
      const { found, ...rest } = await trial(how, calls, ai, calling(CALL_S));
      return Object.assign(row, rest, verdict(found));
    }
    const { errors, ...found } = await trial(how, calls, ai, use);
    Object.assign(row, found);
    const failed = failure({ errors, ...found }, calls);
    if (failed) row.failed = failed;
  } catch (error) {
    row.failed = error.message;
  }
  return row;
}

const [calls, rounds] = [Number(callsText), Number(roundsText)];
if (!(calls >= 1 && calls <= MOST_CALLS)) throw new Error(`CALLS is 1 to ${MOST_CALLS}, not ${callsText}`);
fs.mkdirSync(inWork('agent/logs'), { recursive: true });
fs.mkdirSync(inWork('agent/flows'), { recursive: true });
record('agent/sound', () => run('node', 'sound/microphone.mjs'));
if (interrupts) record(BARGE, writeMicrophone, SAID_B);
const summary = interrupts
  ? (row) => `${Math.round(row.stop_ms)} ms until it stopped, ${Math.round(row.reanswer_ms)} ms until the next answer`
  : (row) => `${row.cpu_per_call.toFixed(3)} % per call, ${row.busy_mb.toFixed(1)} MB, ${Math.round(row.startup_ms)} ms start, ${row.answered}/${row.asked}`;
const begin = (label) => ({ server: label, build: buildOf(label, 0), size_bytes: bytesOf(label), work, calls, measured_by: measuredBy(...load()) });
await runRounds(file, rounds, names.filter((name) => waysOf(name)[transport]), begin, one, (row) => [row.server, row.failed ?? summary(row)]);
process.exit(0);
