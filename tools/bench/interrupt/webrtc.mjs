// Reactive WebRTC bridge for interruption benchmarks (aortum and Pipecat).
// Usage: node interrupt/webrtc.mjs KIND URL CALLS [SOUND_DIR]
// Spawns Blood `caller` in `interrupt` mode, then scores its observations via shared scorer.mjs.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { START } from '../callers/flow.mjs';
import { inWork } from '../work.mjs';
import { CALL_DEADLINE_MS } from './protocol.mjs';
import { scoreObservations } from './scorer.mjs';

const [kind, url, callsText, soundDirArg] = process.argv.slice(2);
const calls = Number(callsText ?? 1);
const soundDir = soundDirArg ?? inWork('agent/sound');
const errors = [];
const sessions = [];

async function post(headers, body) {
  const answer = await fetch(`${url}/api/offer`, { method: 'POST', headers, body });
  if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
  return answer.text();
}

const session = () =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url.replace('http', 'ws')}/api/talk`);
    sessions.push(ws);
    ws.onerror = () => reject(new Error('no session'));
    ws.onmessage = (e) => {
      const message = JSON.parse(e.data);
      if (message.type === 'error') errors.push(e.data);
      if (message.type === 'session') {
        ws.send(START);
        resolve(message.id);
      }
    };
  });

const OFFER = {
  aorta: async (sdp) => post({ 'Content-Type': 'application/sdp', 'X-Session': await session() }, sdp),
  pipecat: async (sdp) => JSON.parse(await post({ 'Content-Type': 'application/json' }, JSON.stringify({ sdp, type: 'offer' }))).sdp,
};

const bridge = http.createServer(async (req, res) => {
  const parts = [];
  try {
    for await (const part of req) parts.push(part);
    res.setHeader('Content-Type', 'application/sdp');
    res.end(await OFFER[kind](Buffer.concat(parts).toString()));
  } catch (e) {
    errors.push(e.message);
    res.writeHead(500).end();
  }
});

await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
const port = String(bridge.address().port);
const seconds = String(Math.ceil(CALL_DEADLINE_MS / 1000));
console.log('ready');

async function runCall(i) {
  const caller = spawn(inWork('agent/bin/load.exe'), ['interrupt', port, '/', seconds, soundDir], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  caller.stdout.on('data', (part) => {
    out += part;
  });
  await new Promise((resolve) => caller.on('exit', resolve));
  const trace = JSON.parse(out.trim().split('\n').at(-1));
  if (trace.error) errors.push(`call ${i}: ${trace.error}`);
  return scoreObservations({
    sampleRate: 16000,
    prebufferMs: 0,
    triggerAtMs: trace.trigger_us !== undefined ? trace.trigger_us / 1000 : null,
    interruptEndAtMs: trace.interrupt_end_us !== undefined ? trace.interrupt_end_us / 1000 : null,
    frames: (trace.frames ?? []).map((f) => ({ at_ms: f.at_us / 1000, kind: f.kind })),
    endAtMs: trace.end_us !== undefined ? trace.end_us / 1000 : undefined,
    lostPackets: trace.lost ?? 0,
    disconnectError: trace.error || null,
  });
}

const summaries = await Promise.all(Array.from({ length: calls }, (_, i) => runCall(i)));
for (const ws of sessions) ws.close();
bridge.close();
console.log(JSON.stringify({ calls: summaries, errors }));
process.exit(0);
