// The callers over WebRTC post plain SDP. This stands between them and the contestants, which want it wrapped in different ways.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { inWork } from '../work.mjs';
import { START } from './flow.mjs';

/** Starts it for a contestant at `url`. What goes wrong is added to `errors`. */
export async function openBridge(kind, url, errors) {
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

  const server = http.createServer(async (req, res) => {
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: String(server.address().port), hangUp: () => { for (const ws of sessions) ws.close(); } };
}

/** One call through the bridge at `port` by a `caller` process, which plays `packets`. It resolves to what that found. */
export async function callOnce(port, seconds, packets, ...mode) {
  const caller = spawn(inWork('agent/bin/load.exe'), [port, '/', String(seconds), inWork(packets), ...mode], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  caller.stdout.on('data', (part) => { out += part; });
  await once(caller, 'close');
  return JSON.parse(out);
}
