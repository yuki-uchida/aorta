import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { encodePcm16, rms, tone } from '../../e2e/audio.mjs';
import { socketOf } from '../callers/sockets.mjs';
import { FRAME, RATE } from '../callers/speech.mjs';
import { microphoneOf } from './microphone.mjs';
import { QUIET_FRAMES, REPLY_A, REPLY_B, TONES } from './protocol.mjs';
import { verdict } from './score.mjs';
import { callAll } from './websocket.mjs';

const samples = (bytes) => new Int16Array(new Uint8Array(bytes).buffer);
const spoken = (ms) => samples(encodePcm16(tone(200, ms, { sampleRate: RATE })));
const [A, B] = [spoken(600), spoken(1200)];

/** One message of a server, and the whole messages of a client at the start of `bytes` with what is left, or `null` if it hangs up. */
function pack(message) {
  const [head, body] = [Buffer.alloc(10), Buffer.from(message)];
  head[0] = typeof message === 'string' ? 0x81 : 0x82;
  head[1] = 127;
  head.writeBigUInt64BE(BigInt(body.length), 2);
  return Buffer.concat([head, body]);
}
function unpack(bytes) {
  const messages = [];
  for (;;) {
    const short = bytes[1] & 127;
    const at = short === 126 ? 4 : 2;
    const size = short === 126 && bytes.length >= 4 ? bytes.readUInt16BE(2) : short;
    if (bytes.length < at + 4 + size) return [messages, bytes];
    const body = bytes.subarray(at + 4, at + 4 + size).map((x, i) => x ^ bytes[at + (i % 4)]);
    if ((bytes[0] & 15) === 8) return [messages, null];
    messages.push(body);
    bytes = bytes.subarray(at + 4 + size);
  }
}

/** Answers 200 ms after each utterance with a whole reply at once, and sends `flush` when it has heard 100 ms of the next. */
async function agent({ rate, read, write, flush }) {
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    const key = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    let [left, loud, quiet, talking] = [Buffer.alloc(0), 0, 0, false];
    const replies = [REPLY_A, REPLY_B];
    const hear = (pcm) => {
      const voice = rms(pcm) > 1000;
      [loud, quiet] = voice ? [loud + 1, 0] : [0, quiet + 1];
      if (!talking && loud === 5) {
        talking = true;
        if (replies.length === 1 && flush) socket.write(pack(flush));
      }
      if (!talking || quiet < 10 || !replies.length) return;
      talking = false;
      const { hz, ms } = TONES[replies.shift()];
      socket.write(pack(write(encodePcm16(tone(hz, ms, { sampleRate: rate, amplitude: 0.25 })))));
    };
    socket.on('error', () => {});
    socket.on('data', (part) => {
      const [messages, rest] = unpack(Buffer.concat([left, part]));
      for (const message of messages) hear(read(message));
      if (rest) left = Buffer.from(rest);
      else socket.destroy();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

const RAW = { rate: RATE, read: samples, write: (pcm) => pcm, flush: '{"type":"flush"}' };
const TEN = {
  rate: 24000,
  read: (message) => samples(Buffer.from(JSON.parse(message).audio, 'base64')),
  write: (pcm) => JSON.stringify({ type: 'audio', audio: pcm.toString('base64') }),
  flush: '{"type":"cmd","name":"flush"}',
};

async function interrupted(kind, way) {
  const server = await agent(way);
  try {
    return verdict(await callAll(kind, `ws://127.0.0.1:${server.address().port}`, 1, 20, microphoneOf(A, B)));
  } finally {
    server.close();
  }
}

test('calls over WebSocket', { concurrency: true }, async (t) => {
  for (const [kind, way] of [['pipecat', RAW], ['ten', TEN]]) {
    t.test(`a reply of ${kind} that is dropped after 100 ms of voice stops then, and the next one comes after 200 ms of silence`, async () => {
      const { failed, stop_ms, flush_ms, reanswer_ms } = await interrupted(kind, way);
      assert.equal(failed, undefined);
      assert.ok(flush_ms >= 75 && flush_ms < 200, `${flush_ms} ms`);
      assert.ok(Math.abs(stop_ms - flush_ms) <= 15, `${stop_ms} ms, and told after ${flush_ms} ms`);
      assert.ok(reanswer_ms >= 180 && reanswer_ms < 350, `${reanswer_ms} ms`);
    });
  }
  t.test('a reply that nobody drops fails', async () => {
    assert.match((await interrupted('pipecat', { ...RAW, flush: null })).failed, /still heard after the caller had finished/);
  });
});

test('a call that is never answered ends in time', async () => {
  const server = http.createServer().on('upgrade', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const found = await callAll('pipecat', `ws://127.0.0.1:${server.address().port}`, 1, 0.3, microphoneOf(A, B));
  assert.match(verdict(found).failed, /no answer/);
  server.closeAllConnections();
  server.close();
});

test('the frames that a caller repeats are silent, and B begins right after the first of them', () => {
  const { pcm, askFrames } = microphoneOf(A, B);
  const quiet = (frame) => pcm.subarray(frame * FRAME, (frame + 1) * FRAME).every((x) => Math.abs(x) <= 6);
  const last = pcm.length / FRAME - 1;
  assert.ok(Number.isInteger(last));
  for (let i = 0; i < QUIET_FRAMES; i++) assert.ok(quiet(askFrames - 1 - i) && quiet(last - i));
  assert.ok(!quiet(askFrames - 1 - QUIET_FRAMES) && !quiet(askFrames) && !quiet(last - QUIET_FRAMES));
});

test('a message that tells the page to drop its sound is told from the others', () => {
  const [raw, ten] = [socketOf('aorta', '', []), socketOf('ten', '', [])];
  assert.deepEqual(['{"type":"flush"}', '{"type":"text"}', new ArrayBuffer(4)].map(raw.isFlush), [true, false, false]);
  assert.deepEqual(['{"type":"cmd","name":"flush"}', '{"type":"audio","audio":""}'].map(ten.isFlush), [true, false]);
});
