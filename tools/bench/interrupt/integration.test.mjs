// Local end-to-end integration tests for interrupt/fake_ai.mjs + interrupt/websocket.mjs + interrupt/scorer.mjs
// + TEN graph wiring. Uses a zero-dependency local RFC 6455 WebSocket server simulating four contestant behaviors.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { properties } from '../agents/ten/graphs.mjs';
import { startInterruptFakeAi } from './fake_ai.mjs';
import { FRAME_IN, FRAME_MS, RATE_IN, RATE_TTS, rms } from './protocol.mjs';
import { evaluateTrial } from './scorer.mjs';
import { runWebsocketInterrupt } from './websocket.mjs';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(opcode, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = buf.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len <= 0xffff) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, buf]);
}

function makeWav(pcm16, sampleRate = RATE_IN) {
  const header = Buffer.alloc(44);
  const bytes = pcm16.byteLength;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  return Buffer.concat([header, Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength)]);
}

/** Downsamples 24 kHz Int16 PCM to 16 kHz Int16 PCM via linear interpolation for the simulated server. */
function downsample24to16(buf24) {
  const src = new Int16Array(buf24.buffer, buf24.byteOffset, buf24.byteLength / 2);
  const outLen = Math.floor((src.length * 2) / 3);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * 1.5;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const s0 = src[i0] ?? 0;
    const s1 = src[Math.min(i0 + 1, src.length - 1)] ?? s0;
    out[i] = Math.round(s0 + (s1 - s0) * frac);
  }
  return out;
}

/**
 * Starts a minimal RFC 6455 simulated voice agent backed by `aiUrl`:
 * - mode `'paced-flush'`: paces 20 ms 16 kHz frames and sends `{"type":"flush"}` on VAD onset (100 ms).
 * - mode `'burst-flush-ten'`: sends TEN JSON base64 24 kHz burst and sends `{"type":"cmd","name":"flush"}` on VAD onset.
 * - mode `'burst-no-flush'`: sends 6 s burst immediately and never sends flush (negative control).
 * - mode `'late-only'`: ignores VAD onset and only flushes after STT finishes (negative control).
 */
async function startMockAgent(aiUrl, mode) {
  const server = http.createServer();
  const sockets = new Set();

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);

    let buf = Buffer.alloc(0);
    let speech = false;
    let loudRun = 0;
    let quietRun = 0;
    let recorded = [];
    let activeTimer = null;
    let gen = 0;

    const sendText = (text) => !socket.destroyed && socket.write(encodeWsFrame(1, Buffer.from(text)));
    const sendBin = (data) => !socket.destroyed && socket.write(encodeWsFrame(2, data));

    const cancelReply = (sendFlush) => {
      gen++;
      if (activeTimer) {
        clearInterval(activeTimer);
        activeTimer = null;
      }
      if (!sendFlush) return;
      if (mode === 'burst-flush-ten') sendText(JSON.stringify({ type: 'cmd', name: 'flush' }));
      else if (mode !== 'burst-no-flush') sendText(JSON.stringify({ type: 'flush' }));
    };

    const respond = async (pcmChunks) => {
      const myGen = ++gen;
      const total = pcmChunks.reduce((n, c) => n + c.length, 0);
      const joined = new Int16Array(total);
      let off = 0;
      for (const c of pcmChunks) {
        joined.set(c, off);
        off += c.length;
      }
      const wav = makeWav(joined, RATE_IN);
      const form = new FormData();
      form.append('model', 'whisper-1');
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'u.wav');
      const sttRes = await fetch(`${aiUrl}/v1/audio/transcriptions`, { method: 'POST', body: form });
      const { text } = await sttRes.json();
      if (!text) return;
      if (mode === 'late-only') cancelReply(true);
      if (myGen !== gen && mode !== 'late-only') return;

      const chatRes = await fetch(`${aiUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'fake', stream: false, messages: [{ role: 'user', content: text }] }),
      });
      const chatJson = await chatRes.json();
      const replyText = chatJson.choices[0].message.content;

      const ttsRes = await fetch(`${aiUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'tts-1', voice: 'alloy', response_format: 'pcm', input: replyText }),
      });
      const pcm24 = Buffer.from(await ttsRes.arrayBuffer());
      if (myGen !== gen && mode !== 'late-only') return;

      if (mode === 'burst-flush-ten') {
        sendText(JSON.stringify({ type: 'audio', audio: pcm24.toString('base64') }));
        return;
      }
      const pcm16 = downsample24to16(pcm24);
      if (mode === 'burst-no-flush') {
        sendBin(Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength));
        return;
      }
      let cursor = 0;
      const playGen = gen;
      activeTimer = setInterval(() => {
        if (playGen !== gen || socket.destroyed || cursor >= pcm16.length) {
          clearInterval(activeTimer);
          activeTimer = null;
          return;
        }
        const slice = pcm16.subarray(cursor, Math.min(cursor + FRAME_IN, pcm16.length));
        cursor += FRAME_IN;
        sendBin(Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength));
      }, FRAME_MS);
    };

    const onAudioFrame = (pcm) => {
      const loud = rms(pcm) > 0.03;
      if (!speech) {
        if (loud) {
          loudRun++;
          recorded.push(pcm);
          if (loudRun >= 5) {
            speech = true;
            quietRun = 0;
            if (mode !== 'late-only') cancelReply(mode !== 'burst-no-flush');
          }
        } else {
          loudRun = 0;
          recorded = [];
        }
      } else {
        recorded.push(pcm);
        if (loud) {
          quietRun = 0;
        } else {
          quietRun++;
          if (quietRun >= 30) {
            speech = false;
            loudRun = 0;
            quietRun = 0;
            const utt = recorded;
            recorded = [];
            void respond(utt);
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let pos = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          pos = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          pos = 10;
        }
        const need = pos + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(pos, pos + 4) : null;
        if (masked) pos += 4;
        const payload = Buffer.from(buf.subarray(pos, pos + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(need);

        if (opcode === 8) {
          cancelReply(false);
          socket.end();
          return;
        }
        if (opcode === 2 && payload.length >= 2) {
          onAudioFrame(new Int16Array(payload.buffer, payload.byteOffset, payload.byteLength / 2));
        } else if (opcode === 1 && mode === 'burst-flush-ten') {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.audio) {
            const raw = Buffer.from(msg.audio, 'base64');
            onAudioFrame(new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2));
          }
        }
      }
    });
    socket.on('close', () => {
      cancelReply(false);
      sockets.delete(socket);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    close: () => {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('end-to-end WebSocket interruption succeeds for paced+flush contestant and validates STT/LLM B', async () => {
  const ai = await startInterruptFakeAi({ port: 0, soundDir: '/nonexistent-uses-synthetic' });
  const agent = await startMockAgent(ai.url, 'paced-flush');
  try {
    const res = await runWebsocketInterrupt({
      kind: 'aorta',
      url: agent.wsUrl,
      calls: 1,
      soundDir: '/nonexistent-uses-synthetic',
      deadlineMs: 12_000,
    });
    const trial = evaluateTrial(res.calls, ai.stats, 1, res.errors);
    assert.equal(trial.failed, undefined, trial.failed);
    assert.equal(trial.interrupted, 1);
    assert.equal(trial.reanswered, 1);
    assert.ok(trial.stop_ms >= 60 && trial.stop_ms <= 350, `unexpected stop_ms=${trial.stop_ms}`);
    assert.ok(trial.flush_ms >= 60 && trial.flush_ms <= 350, `unexpected flush_ms=${trial.flush_ms}`);
    assert.ok(trial.queued_ms_at_interrupt <= 120, `unexpected queued=${trial.queued_ms_at_interrupt}`);
    assert.equal(ai.stats.sttA, 1);
    assert.equal(ai.stats.sttB, 1);
    assert.equal(ai.stats.llmB, 1);
  } finally {
    await agent.close();
    await ai.close();
  }
});

test('end-to-end TEN-style bursty contestant WITH flush passes and exposes large queued_ms_at_interrupt', async () => {
  const ai = await startInterruptFakeAi({ port: 0, soundDir: '/nonexistent-uses-synthetic' });
  const agent = await startMockAgent(ai.url, 'burst-flush-ten');
  try {
    const res = await runWebsocketInterrupt({
      kind: 'ten',
      url: `ws://127.0.0.1:${agent.port}`,
      calls: 1,
      soundDir: '/nonexistent-uses-synthetic',
      deadlineMs: 12_000,
    });
    const trial = evaluateTrial(res.calls, ai.stats, 1, res.errors);
    assert.equal(trial.failed, undefined, trial.failed);
    assert.equal(trial.interrupted, 1);
    assert.ok(trial.queued_ms_at_interrupt >= 4000, `expected burst queue >= 4000 ms, got ${trial.queued_ms_at_interrupt}`);
    assert.ok(trial.stop_ms <= 350, `expected prompt flush stop_ms, got ${trial.stop_ms}`);
  } finally {
    await agent.close();
    await ai.close();
  }
});

test('negative control: bursty contestant WITHOUT flush fails interruption', async () => {
  const ai = await startInterruptFakeAi({ port: 0, soundDir: '/nonexistent-uses-synthetic' });
  const agent = await startMockAgent(ai.url, 'burst-no-flush');
  try {
    const res = await runWebsocketInterrupt({
      kind: 'pipecat',
      url: agent.wsUrl,
      calls: 1,
      soundDir: '/nonexistent-uses-synthetic',
      deadlineMs: 11_000,
    });
    const trial = evaluateTrial(res.calls, ai.stats, 1, res.errors);
    assert.ok(trial.failed, 'expected burst without flush to fail');
    assert.equal(trial.interrupted, 0);
    assert.equal(trial.stop_ms, null);
  } finally {
    await agent.close();
    await ai.close();
  }
});

test('negative control: late-interruption contestant (stops only on final STT) is flagged and rejected', async () => {
  const ai = await startInterruptFakeAi({ port: 0, soundDir: '/nonexistent-uses-synthetic' });
  const agent = await startMockAgent(ai.url, 'late-only');
  try {
    const res = await runWebsocketInterrupt({
      kind: 'pipecat',
      url: agent.wsUrl,
      calls: 1,
      soundDir: '/nonexistent-uses-synthetic',
      deadlineMs: 13_000,
    });
    const trial = evaluateTrial(res.calls, ai.stats, 1, res.errors);
    assert.ok(trial.failed, 'expected late interruption to fail');
    assert.equal(trial.late_interruptions, 1);
    assert.equal(trial.stop_ms, null);
  } finally {
    await agent.close();
    await ai.close();
  }
});

test('TEN graph properties keep normal graph unchanged and wire VAD flush only in interrupt mode', () => {
  const normal = JSON.parse(properties(1, 19000, 'http://127.0.0.1:18000/v1'));
  const nConns = normal.ten.predefined_graphs[0].graph.connections;
  assert.equal(nConns.find((c) => c.extension === 'main_control').cmd, undefined);
  assert.equal(nConns.find((c) => c.extension === 'websocket_server').cmd, undefined);

  const intr = JSON.parse(properties(1, 19000, 'http://127.0.0.1:18000/v1', { interrupt: true }));
  const iConns = intr.ten.predefined_graphs[0].graph.connections;
  assert.deepEqual(iConns.find((c) => c.extension === 'main_control').cmd, [
    { name: 'start_of_sentence', source: [{ extension: 'vad' }] },
  ]);
  assert.deepEqual(iConns.find((c) => c.extension === 'websocket_server').cmd, [
    { name: 'flush', source: [{ extension: 'main_control' }] },
  ]);
});
