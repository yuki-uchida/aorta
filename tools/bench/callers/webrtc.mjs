// node webrtc.mjs KIND URL CALLS SECONDS : calls over WebRTC, each a `caller` process of its own. The last line on stdout is JSON.
// The callers post plain SDP. This stands between them and the contestants, which want it wrapped in different ways.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { inWork, median, sleep } from '../work.mjs';
import { PERIOD_MS } from './speech.mjs';
import { START } from './flow.mjs';

const [kind, url] = process.argv.slice(2);
const [calls, seconds] = process.argv.slice(4).map(Number);
const errors = [];
const sessions = [];

async function post(headers, body) {
  const answer = await fetch(`${url}/api/offer`, { method: 'POST', headers, body });
  if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
  return answer.text();
}

/** Opens the page's WebSocket, which a call of our studio belongs to, and resolves to its session. */
const session = () => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${url.replace('http', 'ws')}/api/talk`);
  sessions.push(ws);
  ws.onerror = () => reject(new Error('no session'));
  ws.onmessage = (e) => {
    const message = JSON.parse(e.data);
    if (message.type === 'error') errors.push(e.data);
    if (message.type === 'session') { ws.send(START); resolve(message.id); }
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
const end = performance.now() + seconds * 1000;
console.log('ready');

async function call(i) {
  await sleep((i * PERIOD_MS) / calls);
  const left = String(Math.round((end - performance.now()) / 1000));
  const caller = spawn(inWork('agent/bin/load.exe'), [port, '/', left, inWork('agent/sound/mic.opus_packets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  caller.stdout.on('data', (part) => { out += part; });
  await new Promise((resolve) => caller.on('exit', resolve));
  const result = JSON.parse(out);
  if (result.error) errors.push(`call ${i}: ${result.error}`);
  return result;
}
const results = await Promise.all(Array.from({ length: calls }, (_, i) => call(i)));
for (const ws of sessions) ws.close();
const sum = (key) => results.reduce((total, r) => total + r[key], 0);
const lateMs = results.flatMap((r) => r.late_us.map((us) => us / 1000));
console.log(JSON.stringify({ asked: sum('asked'), answered: lateMs.length, heard_ms: sum('heard_ms'), late_ms: median(lateMs), worst_ms: Math.max(0, ...lateMs), lost: sum('lost'), errors }));
process.exit(0);
