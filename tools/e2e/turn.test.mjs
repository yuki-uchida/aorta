// apps/turn between two callers that let nothing but the relay through: our caller with our echo, and Chrome with
// our echo, over UDP and over TCP. All of it stays on 127.0.0.1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import dgram from 'node:dgram';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { buildApp, startEcho } from './apps_helper.mjs';
import { launchBrowser } from './browser.mjs';
import { startServer } from './server.mjs';

const SECRET = 'only for tests';

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

/** Starts the TURN server with a shared secret, and makes a login as a web server would. */
async function startTurn() {
  const port = await freePort();
  const server = await startServer(buildApp('turn'), ['--address', '127.0.0.1', '--port', String(port), '--private-peers'], {
    name: 'turn', port, env: { TURN_SECRET: SECRET },
  });
  const username = `${Math.floor(Date.now() / 1000) + 600}:somebody`;
  const credential = createHmac('sha1', SECRET).update(username).digest('base64');
  return { port, username, credential, stop: () => server.stop() };
}

/** A TCP port that leads to `port`, with nothing behind it for UDP. So who gets through has used TCP. */
async function tcpDoor(port) {
  const door = net.createServer((socket) => {
    const inner = net.connect(port, '127.0.0.1');
    socket.pipe(inner).pipe(socket);
    for (const [one, other] of [[socket, inner], [inner, socket]]) one.on('error', () => other.destroy());
  }).listen(0, '127.0.0.1');
  await once(door, 'listening');
  return { port: door.address().port, close: () => door.close() };
}

/** The same for UDP: a port that nothing listens at over TCP. */
async function udpDoor(port) {
  const door = dgram.createSocket('udp4').bind(0, '127.0.0.1');
  await once(door, 'listening');
  const inner = new Map();
  door.on('message', (bytes, from) => {
    if (!inner.has(from.port)) inner.set(from.port, dgram.createSocket('udp4').on('message', (back) => door.send(back, from.port, from.address)).bind(0, '127.0.0.1'));
    inner.get(from.port).send(bytes, port, '127.0.0.1');
  });
  return { port: door.address().port, close: () => [door, ...inner.values()].forEach((socket) => socket.close()) };
}

/** Runs in the page: calls through the relay alone and returns what came back, and how it went. */
async function callThroughRelay(url, iceServers) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' });
  const channel = pc.createDataChannel('words');
  const opened = new Promise((resolve) => { channel.onopen = resolve; });
  const answers = [];
  // One relay is enough. The other network adapters of the computer can't reach 127.0.0.1 and take long to give up.
  const relayed = new Promise((resolve) => { pc.onicecandidate = resolve; });
  await pc.setLocalDescription();
  await relayed;
  const response = await fetch(url, { method: 'POST', body: pc.localDescription.sdp });
  await pc.setRemoteDescription({ type: 'answer', sdp: await response.text() });
  await opened;
  // Long enough for several packets each.
  const words = Array.from({ length: 20 }, (_, i) => `${i} `.repeat(3000));
  const all = new Promise((resolve) => { channel.onmessage = ({ data }) => { answers.push(data); if (answers.length === words.length) resolve(); }; });
  for (const word of words) channel.send(word);
  await all;
  const stats = [...(await pc.getStats()).values()];
  const pair = stats.find((s) => s.id === stats.find((t) => t.type === 'transport').selectedCandidatePairId);
  const { candidateType, relayProtocol } = stats.find((s) => s.id === pair.localCandidateId);
  return { same: words.every((word, i) => word === answers[i]), candidateType, relayProtocol };
}

test('our caller reaches our echo through the TURN server over UDP and over TCP', async () => {
  const turn = await startTurn();
  const [udp, tcp] = await Promise.all([udpDoor(turn.port), tcpDoor(turn.port)]);
  try {
    await Promise.all([['turn', udp.port], ['turn-tcp', tcp.port]].map(async ([way, port]) => {
      const relay = `${way}=127.0.0.1:${port},${turn.username},${turn.credential}`;
      const echo = await startEcho(relay, 'only=relay');
      try {
        const { port: signalling, pathname } = new URL(echo.url);
        const caller = spawn(buildApp('rtc_call'), [signalling, pathname, 'sendrecv', '4', 'data', 'here', relay, 'only=relay'], { windowsHide: true });
        let output = '';
        caller.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
        await once(caller, 'close');
        const result = JSON.parse(output.trim().split('\n').at(-1));
        assert.equal(result.error, '');
        assert.equal(result.via, 'Via.Relay');
        assert.ok(result.tracks[0].heard > 100, `heard only ${result.tracks[0].heard} frames`);
        assert.ok(result.asked > 0 && result.messages === result.asked);
      } finally {
        await echo.stop();
      }
    }));
  } finally {
    udp.close();
    tcp.close();
    await turn.stop();
  }
});

test('Chrome reaches our echo through the TURN server over UDP and over TCP', async () => {
  const turn = await startTurn();
  const echo = await startEcho();
  // A page may only post to where it came from.
  const site = http.createServer(async (request, response) => {
    if (request.method === 'GET') { response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>'); return; }
    let body = '';
    for await (const chunk of request) body += chunk;
    response.end(await (await fetch(echo.url, { method: 'POST', body })).text());
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const url = `http://127.0.0.1:${site.address().port}/`;
  // Chrome doesn't use 127.0.0.1 by itself.
  const browser = await launchBrowser({ args: ['--allow-loopback-in-peer-connection'] });
  try {
    await Promise.all(['udp', 'tcp'].map(async (transport) => {
      const page = await browser.open(url);
      const servers = [{ urls: `turn:127.0.0.1:${turn.port}?transport=${transport}`, username: turn.username, credential: turn.credential }];
      const result = await page.evaluate(`(${callThroughRelay})('${url}', ${JSON.stringify(servers)})`, { timeoutMs: 20_000 });
      assert.deepEqual(result, { same: true, candidateType: 'relay', relayProtocol: transport });
    }));
  } finally {
    await browser.close();
    site.close();
    await echo.stop();
    await turn.stop();
  }
});
