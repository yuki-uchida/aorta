// What is compared, and how each one is started. All of them take the same calls and use the same AI services.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { HERE, WORK, inWork, python } from './work.mjs';
import { properties } from './agents/ten/graphs.mjs';

export const AI_PORT = 18000;
const AI = `http://127.0.0.1:${AI_PORT}/v1`;

const callers = (program, kind, url) => (calls, seconds) => [...program, ...(kind ? [kind] : []), url, String(calls), String(seconds)];
const overWebSocket = (kind, url) => callers(['node', 'callers/websocket.mjs'], kind, url);
const overWebRtc = (kind, url) => callers(['node', 'callers/webrtc.mjs'], kind, url);

function aorta(exe) {
  const ai = ['--ai', AI, '--model', 'fake', '--stt', AI, '--stt-model', 'whisper-1', '--tts', AI, '--tts-model', 'tts-1', '--voice', 'alloy'];
  const build = createHash('sha256').update(fs.readFileSync(inWork(exe))).digest('hex').slice(0, 12);
  return { build, run: [inWork(exe), '--port', '18200', ...ai, '--flows', inWork('flows')], port: 18200 };
}

const pipecat = (env) => ({ run: [python('pipecat'), '-O', `${HERE}/agents/pipecat_bot.py`], env: { PORT: '18100', AI_URL: AI, HF_HUB_OFFLINE: '1', ...env }, port: 18100 });
const pipecatSocket = (env) => ({ ...pipecat(env), callers: overWebSocket('pipecat', 'ws://127.0.0.1:18100/ws') });
const pipecatRtc = (env) => ({ ...pipecat({ RTC: '1', ...env }), callers: overWebRtc('pipecat', 'http://127.0.0.1:18100') });

function ten() {
  const app = inWork('ten/app');
  const system = (name) => `${app}/ten_packages/system/${name}`;
  return {
    run: [python('ten'), '-O', 'main.py'],
    cwd: app,
    env: {
      PYTHONPATH: [system('ten_runtime_python/lib'), system('ten_runtime_python/interface'), system('ten_ai_base/interface')].join(';'),
    },
    port: 19000,
    prepare: (calls) => fs.writeFileSync(`${app}/property.json`, properties(calls, 19000, AI)),
    callers: overWebSocket('ten', 'ws://127.0.0.1:PORT'),
  };
}

const KEYS = { LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secretsecretsecretsecretsecretsecret' };

/** LiveKit's server wants an address of a real network card, even when both ends are on this computer. */
function serverConfig() {
  const { address } = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal);
  const ip = process.env.BENCH_IP ?? address;
  return JSON.stringify({
    port: 17880,
    bind_addresses: ['127.0.0.1'],
    rtc: { udp_port: 17882, tcp_port: 17881, use_external_ip: false, node_ip: ip, ips: { includes: [`${ip}/32`] }, stun_servers: [] },
    keys: { [KEYS.LIVEKIT_API_KEY]: KEYS.LIVEKIT_API_SECRET },
    logging: { level: 'error' },
  });
}

function livekit(env) {
  const url = 'ws://127.0.0.1:17880';
  const config = inWork('livekit/server.yaml');
  return {
    run: [python('livekit'), '-O', `${HERE}/agents/livekit_agent.py`, 'start'],
    env: { LIVEKIT_URL: url, ...KEYS, AI_URL: AI, ...env },
    ready: /registered worker/,
    prepare: () => fs.writeFileSync(config, serverConfig()),
    server: [inWork('livekit/livekit-server.exe'), '--config', config],
    callers: callers([python('livekit'), 'callers/livekit_rooms.py'], null, url),
    callerEnv: { ...KEYS, BENCH_WORK: WORK },
  };
}

/**
 * `exe` is a build of `apps/studio` in the work folder. "light" is Pipecat with a detector as simple as ours, and LiveKit Agents with
 * only one job that waits for a call.
 */
export const CONTESTANTS = {
  aorta: (exe = 'studio.exe') => ({ ...aorta(exe), callers: overWebSocket('aorta', 'ws://127.0.0.1:18200/api/talk') }),
  aorta_rtc: (exe = 'studio.exe') => ({ ...aorta(exe), callers: overWebRtc('aorta', 'http://127.0.0.1:18200') }),
  pipecat: () => pipecatSocket({}),
  pipecat_light: () => pipecatSocket({ VAD: 'energy' }),
  pipecat_smart: () => pipecatSocket({ TURN: 'smart' }),
  pipecat_rtc: () => pipecatRtc({}),
  pipecat_rtc_light: () => pipecatRtc({ VAD: 'energy' }),
  ten,
  livekit: () => livekit({}),
  livekit_light: () => livekit({ IDLE_PROCESSES: '1' }),
};

/** The contestant that `label` names: NAME, or NAME=EXE. */
export function contestantOf(label) {
  const [name, exe] = label.split('=');
  return { name, ...CONTESTANTS[name](exe) };
}

/** Tells one build of ours from another. The other frameworks have none. */
export const buildOf = (label) => contestantOf(label).build;
