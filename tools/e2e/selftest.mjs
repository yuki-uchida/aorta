// Checks the e2e helpers against each other, without our apps: node --test tools/e2e/selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SAMPLE_RATE,
  samplesForMs,
  encodePcm16,
  decodePcm16,
  encodeWav,
  decodeWav,
  silence,
  tone,
  speechLike,
  rms,
  loudnessDb,
  goertzelPower,
  strongestFrequency,
} from './audio.mjs';
import {
  startFakeAi,
  fakeSpeechFrequency,
  fakeSpeechSamples,
  fakeSpeechChars,
  SPEECH_SAMPLE_RATE,
} from './fake_ai.mjs';
import { startServer, startUrlServer, waitForPort } from './server.mjs';
import { launchBrowser } from './browser.mjs';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const HTTP_APP = `
const http = require('node:http');
const port = Number(process.env.TEST_PORT);
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/plain');
  res.end('hello from ' + process.pid);
});
server.listen(port, '127.0.0.1', () => console.log('listening pid=' + process.pid));
`;

async function processGone(pid) {
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

function sseEvents(text) {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data:'))
    .map((block) => block.slice(5).trim());
}

async function postChat(url, body) {
  return fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-key' },
    body: JSON.stringify(body),
  });
}

test('WAV and raw PCM round-trip the same 16-bit mono samples', () => {
  const samples = tone(440, 200, { sampleRate: 16000, amplitude: 0.5 });
  const wav = encodeWav(samples, { sampleRate: 16000 });
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  const decoded = decodeWav(wav);
  assert.equal(decoded.sampleRate, 16000);
  assert.equal(decoded.channels, 1);
  assert.equal(decoded.bitsPerSample, 16);
  assert.equal(decoded.samples.length, samples.length);
  assert.deepEqual(decodePcm16(encodePcm16(samples)), decoded.samples);
  for (let i = 0; i < samples.length; i += 37) assert.ok(Math.abs(decoded.samples[i] - samples[i]) < 1 / 16000);
});

test('decodeWav rejects bytes that are not 16-bit mono PCM', () => {
  assert.throws(() => decodeWav(Buffer.from('not a wav at all, just text')), /RIFF/);
  const stereo = encodeWav(silence(10), { sampleRate: 16000 });
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => decodeWav(stereo), /unsupported WAV/);
  const eightBit = encodeWav(silence(10), { sampleRate: 16000 });
  eightBit.writeUInt16LE(8, 34);
  assert.throws(() => decodeWav(eightBit), /unsupported WAV/);
  const whole = encodeWav(silence(100), { sampleRate: 16000 });
  assert.throws(() => decodeWav(whole.subarray(0, whole.length - 10)), /truncated data chunk/);
});

test('silence is digital silence and a tone has the expected loudness', () => {
  const quiet = silence(100, { sampleRate: 8000 });
  assert.equal(quiet.length, 800);
  assert.equal(rms(quiet), 0);
  assert.equal(loudnessDb(quiet), -Infinity);
  const loud = tone(440, 100, { sampleRate: 8000, amplitude: 0.5 });
  assert.ok(Math.abs(loudnessDb(loud) - (20 * Math.log10(0.5 / Math.SQRT2))) < 0.1);
});

test('strongestFrequency finds a tone with Goertzel candidates and with an FFT', () => {
  const t = tone(700, 500, { sampleRate: 16000, amplitude: 0.4 });
  assert.equal(strongestFrequency(t, { sampleRate: 16000, candidates: [300, 700, 1100] }), 700);
  const fft = strongestFrequency(t, { sampleRate: 16000 });
  assert.ok(Math.abs(fft - 700) < 8, `FFT peak was ${fft}`);
  const offBin = tone(997, 500, { sampleRate: 16000, amplitude: 0.4 });
  const fftOff = strongestFrequency(offBin, { sampleRate: 16000 });
  assert.ok(Math.abs(fftOff - 997) < 8, `FFT peak was ${fftOff}`);
});

test('Goertzel power is larger at a tone than at another frequency', () => {
  const t = tone(600, 300, { sampleRate: 16000, amplitude: 0.5 });
  const at = goertzelPower(t, 600, 16000);
  const off = goertzelPower(t, 900, 16000);
  assert.ok(at > 0.2, `power at 600 Hz was ${at}`);
  assert.ok(off < at / 20, `power at 900 Hz was ${off}`);
});

test('speechLike is loud in voiced stretches and silent in its pauses', () => {
  const speech = speechLike(2000, { sampleRate: DEFAULT_SAMPLE_RATE });
  assert.equal(speech.length, samplesForMs(2000, DEFAULT_SAMPLE_RATE));
  const voiced = speech.subarray(Math.round(0.1 * 16000), Math.round(0.6 * 16000));
  const pause = speech.subarray(Math.round(0.8 * 16000), Math.round(0.95 * 16000));
  assert.ok(loudnessDb(voiced) > -20, `voiced loudness was ${loudnessDb(voiced)}`);
  assert.ok(rms(pause) < 0.0001, `pause rms was ${rms(pause)}`);
  const fundamental = strongestFrequency(voiced, { sampleRate: 16000, candidates: [120, 240, 360, 600] });
  assert.equal(fundamental, 120);
  const second = speech.subarray(Math.round(1.1 * 16000), Math.round(1.3 * 16000));
  assert.ok(loudnessDb(second) > -20, 'the second phrase is voiced again');
});

test('fake_ai streams a chat reply in fragments and records the request', async () => {
  const fake = await startFakeAi();
  try {
    fake.chat.push({ content: 'Hello world', fragmentSize: 2 });
    const res = await postChat(fake.url, { model: 'test-model', stream: true, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const events = sseEvents(await res.text());
    assert.equal(events.at(-1), '[DONE]');
    const chunks = events.slice(0, -1).map((data) => JSON.parse(data));
    assert.ok(chunks.length >= 7, `expected fragments and finish, got ${chunks.length}`);
    assert.equal(chunks.map((c) => c.choices[0].delta.content ?? '').join(''), 'Hello world');
    assert.equal(chunks.at(-1).choices[0].finish_reason, 'stop');
    assert.equal(chunks[0].choices[0].delta.role, 'assistant');
    const record = fake.chatRequests[0];
    assert.equal(record.status, 200);
    assert.equal(record.finished, true);
    assert.equal(record.cancelled, false);
    assert.equal(record.json.model, 'test-model');
    assert.equal(record.headers.authorization, 'Bearer test-key');
  } finally {
    await fake.close();
  }
});

test('fake_ai sends tool calls in fragments in both streaming and whole replies', async () => {
  const fake = await startFakeAi();
  try {
    const args = '{"city":"Tokyo","days":2}';
    fake.chat.push(
      { content: 'Let me check.', toolCalls: [{ id: 'call_abc', name: 'lookup_weather', arguments: args }], fragmentSize: 3 },
      { content: 'Plain answer' },
    );
    const streamed = await postChat(fake.url, { stream: true, messages: [{ role: 'user', content: 'weather?' }] });
    const chunks = sseEvents(await streamed.text()).slice(0, -1).map((data) => JSON.parse(data));
    const content = chunks.map((c) => c.choices[0].delta.content ?? '').join('');
    assert.equal(content, 'Let me check.');
    const callDeltas = chunks.flatMap((c) => c.choices[0].delta.tool_calls ?? []);
    assert.ok(callDeltas.length >= 4, `tool call should arrive in fragments, got ${callDeltas.length} deltas`);
    assert.equal(callDeltas[0].id, 'call_abc');
    assert.equal(callDeltas[0].type, 'function');
    assert.equal(callDeltas[0].function.name, 'lookup_weather');
    assert.equal(callDeltas.map((d) => d.function.arguments ?? '').join(''), args);
    assert.ok(callDeltas.slice(1).every((d) => d.id === undefined && d.function.name === undefined));
    assert.equal(chunks.at(-1).choices[0].finish_reason, 'tool_calls');

    const whole = await postChat(fake.url, { messages: [{ role: 'user', content: 'hello' }] });
    const json = await whole.json();
    assert.equal(json.choices[0].message.content, 'Plain answer');
    assert.equal(json.choices[0].finish_reason, 'stop');
    assert.equal(json.object, 'chat.completion');
  } finally {
    await fake.close();
  }
});

test('fake_ai returns scripted errors, cuts a stream and keeps a never-ending stream open until cancelled', async () => {
  const fake = await startFakeAi();
  try {
    fake.chat.push(
      { error: { status: 429, message: 'slow down', type: 'rate_limit_exceeded', code: 'rate_limit' } },
      { content: 'this stream will be cut in the middle', cutAfter: 3 },
      { content: 'this stream never finishes', hang: true },
      async (body, ctx) => {
        if (ctx.stream) {
          ctx.openSse();
          ctx.sse({ id: 'x', choices: [{ index: 0, delta: { content: body.messages[0].content } }] });
          ctx.sse('[DONE]');
          ctx.end();
          return undefined;
        }
        return `echo:${body.messages[0].content}`;
      },
    );
    const failed = await postChat(fake.url, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(failed.status, 429);
    const err = await failed.json();
    assert.equal(err.error.message, 'slow down');
    assert.equal(err.error.type, 'rate_limit_exceeded');
    assert.equal(fake.requests[0].status, 429);

    const cut = await postChat(fake.url, { stream: true, messages: [{ role: 'user', content: 'x' }] });
    assert.equal(cut.status, 200);
    let cutText = '';
    await assert.rejects(async () => {
      for await (const part of cut.body) cutText += Buffer.from(part).toString('utf8');
    });
    const cutEvents = sseEvents(cutText);
    assert.equal(cutEvents.length, 3);
    assert.ok(!cutEvents.includes('[DONE]'));
    assert.equal(fake.requests[1].finished, false);
    assert.equal(fake.requests[1].cancelled, false);

    const hangRecordIndex = 2;
    const hanging = await postChat(fake.url, { stream: true, messages: [{ role: 'user', content: 'x' }] });
    assert.equal(hanging.status, 200);
    const reader = hanging.body.getReader();
    let hangText = '';
    let hangContent = '';
    const contentOf = (text) =>
      text
        .split('\n\n')
        .slice(0, -1)
        .map((block) => block.replace(/^data:\s*/, '').trim())
        .filter((data) => data && data !== '[DONE]')
        .map((data) => JSON.parse(data).choices[0].delta.content ?? '')
        .join('');
    while (!hangContent.includes('never finishes')) {
      const { value, done } = await reader.read();
      assert.equal(done, false, 'stream ended before the content arrived');
      hangText += Buffer.from(value).toString('utf8');
      hangContent = contentOf(hangText);
    }
    assert.equal(hangContent, 'this stream never finishes');
    assert.ok(!hangText.includes('[DONE]'));
    const next = await Promise.race([
      reader.read().then(() => 'ended'),
      new Promise((resolve) => setTimeout(() => resolve('still open'), 100)),
    ]);
    assert.equal(next, 'still open', 'a hanging stream must not finish or close on its own');
    await reader.cancel();
    await fake.waitForCancel(hangRecordIndex);
    assert.equal(fake.requests[hangRecordIndex].cancelled, true);
    assert.ok(fake.requests[hangRecordIndex].cancelledAt >= fake.requests[hangRecordIndex].receivedAt);

    const manual = await postChat(fake.url, { messages: [{ role: 'user', content: 'handled by hand' }] });
    assert.equal((await manual.json()).choices[0].message.content, 'echo:handled by hand');
    fake.chat.push(async (body, ctx) => {
      ctx.openSse();
      ctx.sse({ choices: [{ delta: { content: body.messages[0].content } }] });
      ctx.sse('[DONE]');
      ctx.end();
    });
    const handled = await postChat(fake.url, { stream: true, messages: [{ role: 'user', content: 'manual stream' }] });
    const handledEvents = sseEvents(await handled.text());
    assert.equal(JSON.parse(handledEvents[0]).choices[0].delta.content, 'manual stream');
    assert.equal(handledEvents.at(-1), '[DONE]');

    const exhausted = await postChat(fake.url, { messages: [] });
    assert.equal(exhausted.status, 500);
    assert.match((await exhausted.json()).error.message, /no chat reply scripted/);
  } finally {
    await fake.close();
  }
});

test('fake_ai transcription checks a real WAV upload and answers with the next scripted text', async () => {
  const fake = await startFakeAi();
  try {
    fake.transcriptions.push('こんにちは', { text: 'second answer', delayMs: 10 });
    const wav = encodeWav(tone(440, 250, { sampleRate: 16000 }), { sampleRate: 16000 });
    const form = () => {
      const data = new FormData();
      data.set('model', 'whisper-1');
      data.set('language', 'ja');
      data.set('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      return data;
    };
    const first = await fetch(`${fake.url}/v1/audio/transcriptions`, { method: 'POST', body: form() });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { text: 'こんにちは' });
    const record = fake.transcriptionRequests[0];
    assert.equal(record.file.filename, 'speech.wav');
    assert.equal(record.file.sampleRate, 16000);
    assert.equal(record.file.channels, 1);
    assert.equal(record.file.bitsPerSample, 16);
    assert.ok(Math.abs(record.file.durationMs - 250) < 1);
    assert.equal(record.file.fields.model, 'whisper-1');
    assert.equal(record.file.fields.language, 'ja');
    assert.equal(record.finished, true);

    const secondForm = form();
    secondForm.set('response_format', 'text');
    const second = await fetch(`${fake.url}/v1/audio/transcriptions`, { method: 'POST', body: secondForm });
    assert.equal(second.status, 200);
    assert.equal(await second.text(), 'second answer');

    fake.transcriptions.push('must stay queued');
    const badData = new FormData();
    badData.set('file', new Blob([Buffer.from('this is not a wav file')], { type: 'audio/wav' }), 'bad.wav');
    const bad = await fetch(`${fake.url}/v1/audio/transcriptions`, { method: 'POST', body: badData });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.message, /invalid WAV/);
    assert.equal(fake.transcriptions[0], 'must stay queued');
    assert.equal(fake.transcriptionRequests[2].status, 400);
  } finally {
    await fake.close();
  }
});

test('fake_ai speech is a 24 kHz tone of 60 ms per character whose pitch follows the text', async () => {
  const fake = await startFakeAi();
  try {
    const short = 'はい';
    const long = 'ありがとうございます、また明日お電話ください。';
    assert.ok(fakeSpeechChars(long) > fakeSpeechChars(short));

    const pcmRes = await fetch(`${fake.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', voice: 'alloy', input: short, response_format: 'pcm' }),
    });
    assert.equal(pcmRes.status, 200);
    const pcm = decodePcm16(Buffer.from(await pcmRes.arrayBuffer()));
    assert.equal(pcm.length, fakeSpeechChars(short) * 60 * 24);
    assert.equal(pcm.length, fakeSpeechSamples(short));
    const pitch = fakeSpeechFrequency(short);
    const heard = strongestFrequency(pcm, { sampleRate: SPEECH_SAMPLE_RATE, candidates: [pitch - 10, pitch, pitch + 10, fakeSpeechFrequency(long)] });
    assert.equal(heard, pitch);
    assert.ok(Math.abs(strongestFrequency(pcm, { sampleRate: SPEECH_SAMPLE_RATE }) - pitch) < 20);

    const wavRes = await fetch(`${fake.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', input: long, response_format: 'wav' }),
    });
    assert.equal(wavRes.status, 200);
    const wav = decodeWav(Buffer.from(await wavRes.arrayBuffer()));
    assert.equal(wav.sampleRate, SPEECH_SAMPLE_RATE);
    assert.equal(wav.samples.length, fakeSpeechChars(long) * 1440);
    assert.ok(wav.samples.length > pcm.length * 3, 'a longer sentence takes longer to say');
    assert.notEqual(fakeSpeechFrequency(long), pitch);
    const longPitch = fakeSpeechFrequency(long);
    assert.equal(strongestFrequency(wav.samples.subarray(0, 24000), { sampleRate: SPEECH_SAMPLE_RATE, candidates: [pitch, longPitch] }), longPitch);
    assert.equal(fake.speechRequests[1].speech.frequency, longPitch);
    assert.equal(fake.speechRequests[1].speech.format, 'wav');

    const mp3 = await fetch(`${fake.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'no mp3 here', response_format: 'mp3' }),
    });
    assert.equal(mp3.status, 400);
    assert.equal(fake.speech.length, 0, 'a rejected speech request does not consume a script entry');
  } finally {
    await fake.close();
  }
});

test('fake_ai can slow the synthesizer and notices when speech is cancelled mid-stream', async () => {
  const fake = await startFakeAi({ speechDelayMsPerChar: 4, speechChunkMs: 20 });
  try {
    const started = performance.now();
    const slow = await fetch(`${fake.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'abcdefghij', response_format: 'pcm' }),
    });
    assert.equal(slow.status, 200);
    const body = Buffer.from(await slow.arrayBuffer());
    const elapsed = performance.now() - started;
    assert.equal(body.length, fakeSpeechSamples('abcdefghij') * 2);
    assert.ok(elapsed >= 30, `10 characters at 4 ms each should take about 40 ms, took ${elapsed.toFixed(1)} ms`);
    assert.equal(fake.speechRequests[0].finished, true);

    const longText = 'a'.repeat(80);
    const aborted = new AbortController();
    const res = await fetch(`${fake.url}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: longText, response_format: 'pcm' }),
      signal: aborted.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    aborted.abort();
    await reader.cancel().catch(() => {});
    await fake.waitForCancel(1);
    assert.equal(fake.speechRequests[1].cancelled, true);
    assert.equal(fake.speechRequests[1].finished, false);
    assert.ok(fake.speechRequests[1].cancelledAt - fake.speechRequests[1].receivedAt < 1000, 'cancel is noticed before the slow speech would end');
  } finally {
    await fake.close();
  }
});

test('fake_ai /book stores what it was sent and answers with a booking id', async () => {
  const fake = await startFakeAi();
  try {
    const first = await fetch(`${fake.url}/book?source=phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-12-28', people: 2 }),
    });
    assert.equal(first.status, 200);
    const answer = await first.json();
    assert.equal(answer.booking.id, 1);
    assert.equal(answer.ok, true);
    const second = await fetch(`${fake.url}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'plain body',
    });
    assert.equal((await second.json()).booking.id, 2);
    assert.equal(fake.books.length, 2);
    assert.deepEqual(fake.books[0].json, { date: '2026-12-28', people: 2 });
    assert.equal(fake.books[0].query.source, 'phone');
    assert.equal(fake.books[0].headers['content-type'], 'application/json');
    assert.equal(fake.books[1].raw, 'plain body');
    assert.equal(fake.books[1].json, undefined);
    assert.equal(fake.bookRequests.length, 2);
    assert.equal(fake.bookRequests[0].kind, 'book');
  } finally {
    await fake.close();
  }
});

test('startServer waits for the port, keeps output and stops only the process it started', async () => {
  const port = await freePort();
  const server = await startServer(process.execPath, ['-e', HTTP_APP], {
    port,
    env: { TEST_PORT: String(port) },
    timeoutMs: 5000,
    name: 'http-app',
  });
  try {
    assert.equal(server.running, true);
    assert.equal(Number.isInteger(server.pid), true);
    assert.equal(server.exitCode, null);
    const res = await fetch(server.url);
    assert.equal(await res.text(), `hello from ${server.pid}`);
    const exitPromise = server.exited;
    const stopped = await server.stop();
    assert.equal(stopped, await exitPromise);
    assert.match(server.stdout, new RegExp(`listening pid=${server.pid}`));
    assert.equal(server.running, false);
    assert.equal(server.exitCode !== null || server.signalCode !== null, true);
    await assert.rejects(fetch(server.url), 'the port is closed after stop');
    assert.equal(await server.stop(), stopped, 'stop is idempotent');
    await assert.rejects(waitForPort(port, { timeoutMs: 100 }), /nothing answered/);
  } finally {
    await server.stop();
  }
});

test('stopping one server leaves another server running', async () => {
  const firstPort = await freePort();
  const secondPort = await freePort();
  const first = await startServer(process.execPath, ['-e', HTTP_APP], { port: firstPort, env: { TEST_PORT: String(firstPort) } });
  const second = await startServer(process.execPath, ['-e', HTTP_APP], { port: secondPort, env: { TEST_PORT: String(secondPort) } });
  try {
    assert.notEqual(first.pid, second.pid);
    await first.stop();
    const res = await fetch(second.url);
    assert.equal(await res.text(), `hello from ${second.pid}`);
    assert.equal(second.running, true);
  } finally {
    await first.stop();
    await second.stop();
  }
});

test('startServer rejects on timeout with the captured output and leaves no process behind', async () => {
  const port = await freePort();
  const script = `
    console.log('starting pid=' + process.pid);
    console.error('boom: cannot bind yet');
    setInterval(() => {}, 1000);
  `;
  let error;
  try {
    await startServer(process.execPath, ['-e', script], { port, timeoutMs: 350 });
  } catch (err) {
    error = err;
  }
  assert.ok(error instanceof Error, 'startServer should reject when the port never answers');
  assert.match(error.message, /did not answer/);
  assert.match(error.message, new RegExp(String(port)));
  assert.match(error.message, /starting pid=(\d+)/);
  assert.match(error.message, /boom: cannot bind yet/);
  const pid = Number(/starting pid=(\d+)/.exec(error.message)[1]);
  assert.equal(await processGone(pid), true, `process ${pid} should have been stopped`);

  await assert.rejects(startServer('definitely-not-an-executable-xyz.exe', [], { port, timeoutMs: 500 }), /could not start|ENOENT/);
});

const MIC_HTML = `<!doctype html><html><head><link rel="icon" href="data:,"></head><body><script>
window.__state = { chunks: [], sampleRate: 0, error: null };
window.__start = async function () {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new AudioContext();
    await ctx.resume();
    window.__state.sampleRate = ctx.sampleRate;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = function (e) { window.__state.chunks.push(Array.from(e.inputBuffer.getChannelData(0))); };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  } catch (e) { window.__state.error = String(e); }
};
</script></body></html>`;

const PAGE_HTML = `<!doctype html><html><head><link rel="icon" href="data:,"></head><body>
<h1 id="title">e2e page</h1>
<button id="btn" onclick="document.querySelector('#out').textContent = 'clicked'">Click me</button>
<div id="out"></div>
<input id="text" autocomplete="off">
<div id="keys"></div>
<script>
document.querySelector('#text').addEventListener('keydown', function (e) {
  document.querySelector('#keys').textContent += e.key;
});
window.__lateValue = new Promise(function (resolve) { setTimeout(function () { resolve(42); }, 30); });
</script></body></html>`;

function startTinyPageServer(html) {
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) });
    });
  });
}

test('browser hears the fake microphone at the frequency written into its WAV file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-selftest-'));
  const wavPath = path.join(dir, 'mic-440.wav');
  const rate = 48000;
  fs.writeFileSync(wavPath, encodeWav(tone(440, 4000, { sampleRate: rate, amplitude: 0.6 }), { sampleRate: rate }));
  const site = await startTinyPageServer(MIC_HTML);
  const browser = await launchBrowser({ fakeAudioFile: wavPath });
  try {
    const page = await browser.open(site.url);
    assert.equal(browser.running, true);
    await page.evaluate('window.__start()');
    await page.waitFor('window.__state.error !== null || window.__state.chunks.length >= 12', { timeoutMs: 8000, description: 'fake microphone samples' });
    const state = await page.evaluate('({ error: window.__state.error, sampleRate: window.__state.sampleRate, chunks: window.__state.chunks })');
    assert.equal(state.error, null, `getUserMedia must succeed: ${state.error}`);
    assert.ok(state.sampleRate >= 8000, `AudioContext sample rate was ${state.sampleRate}`);
    const total = state.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const all = new Float32Array(total);
    let at = 0;
    for (const chunk of state.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    const window = all.subarray(4096, 4096 + 32768);
    assert.ok(loudnessDb(window) > -20, `captured audio was quiet: ${loudnessDb(window)} dBFS`);
    assert.equal(strongestFrequency(window, { sampleRate: state.sampleRate, candidates: [220, 330, 440, 660, 880] }), 440);
    const fft = strongestFrequency(window, { sampleRate: state.sampleRate });
    assert.ok(Math.abs(fft - 440) < 10, `captured FFT peak was ${fft} Hz`);
    assert.deepEqual(page.consoleErrors, []);
    assert.deepEqual(page.failedRequests, []);
    const profileDir = browser.profileDir;
    const browserPid = browser.pid;
    await browser.close();
    assert.equal(browser.running, false);
    assert.equal(await processGone(browserPid), true);
    assert.equal(fs.existsSync(profileDir), false, 'close removes the temporary profile');
    await browser.close();
  } finally {
    await browser.close();
    await site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browser clicks and types with real input events, awaits promises, reports errors and takes screenshots', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-selftest-'));
  const site = await startTinyPageServer(PAGE_HTML);
  const browser = await launchBrowser();
  try {
    const page = await browser.open(site.url);
    assert.equal(await page.evaluate(() => document.querySelector('#title').textContent), 'e2e page');
    assert.deepEqual(await page.evaluate('new Promise((resolve) => setTimeout(() => resolve({ answer: 42 }), 30))'), { answer: 42 });

    await page.click('#btn');
    assert.equal(await page.waitFor('document.querySelector("#out").textContent', { timeoutMs: 2000 }), 'clicked');

    await page.type('#text', 'Hello, 世界 123');
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Hello, 世界 123');
    const keys = await page.evaluate('document.querySelector("#keys").textContent');
    assert.ok(keys.startsWith('Hello, 世界 123'), `keydown saw ${JSON.stringify(keys)}`);
    await page.type('#text', ' replaced', { clear: true });
    assert.equal(await page.evaluate('document.querySelector("#text").value'), ' replaced');

    await assert.rejects(
      page.waitFor('window.__never === true', { timeoutMs: 150, description: 'an impossible condition' }),
      /waitFor timed out after 150 ms: an impossible condition/,
    );
    await assert.rejects(page.waitForSelector('#does-not-exist', { timeoutMs: 150 }), /waitFor timed out after 150 ms: selector #does-not-exist visible/);

    const shot = path.join(dir, 'page.png');
    const png = await page.screenshot(shot);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(fs.existsSync(shot), true);
    assert.deepEqual(fs.readFileSync(shot), png);
    const full = await page.screenshot(undefined, { fullPage: true });
    assert.equal(full.subarray(1, 4).toString('ascii'), 'PNG');

    const deadPort = await freePort();
    await page.evaluate(`(() => {
      console.error('console boom', 42);
      setTimeout(() => { throw new Error('uncaught boom'); }, 0);
      fetch('/missing').catch(() => {});
      fetch('http://127.0.0.1:${deadPort}/gone').catch(() => {});
    })()`);
    await page.waitFor(() => page.consoleErrors.length >= 2 && page.failedRequests.length >= 2, { timeoutMs: 5000, description: 'console errors and failed requests' });
    assert.ok(page.consoleErrors.some((e) => e.source === 'console' && e.text.includes('console boom 42')), JSON.stringify(page.consoleErrors));
    assert.ok(page.consoleErrors.some((e) => e.type === 'uncaught' && e.text.includes('uncaught boom')), JSON.stringify(page.consoleErrors));
    assert.ok(page.failedRequests.some((f) => f.type === 'http' && f.status === 404 && f.url.endsWith('/missing')), JSON.stringify(page.failedRequests));
    assert.ok(page.failedRequests.some((f) => f.type === 'failed' && f.url.includes('/gone') && /ERR_CONNECTION_REFUSED/.test(f.error)), JSON.stringify(page.failedRequests));
    await page.close();
    const profileDir = browser.profileDir;
    const browserPid = browser.pid;
    await browser.close();
    assert.equal(await processGone(browserPid), true);
    assert.equal(fs.existsSync(profileDir), false);
  } finally {
    await browser.close();
    await site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browser language option sets navigator.language and the Accept-Language header', async () => {
  const headers = [];
  const server = http.createServer((req, res) => {
    if (req.url !== '/') { res.writeHead(204); res.end(); return; }
    headers.push(req.headers['accept-language'] ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>language</title><p id="ok">ok</p>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    for (const [language, primary] of [['ja', 'ja'], ['en-US', 'en-US']]) {
      headers.length = 0;
      const browser = await launchBrowser({ language });
      try {
        const page = await browser.open(url);
        const nav = await page.evaluate('navigator.language');
        assert.ok(nav.toLowerCase().split('-')[0].startsWith(primary.split('-')[0]), `navigator.language for ${language} was ${nav}`);
        if (primary === 'en-US') assert.equal(nav, 'en-US');
        assert.equal(headers.length, 1, 'one request reached the server');
        const first = headers[0].split(',')[0].trim().toLowerCase();
        assert.ok(first.startsWith(primary.split('-')[0]), `Accept-Language for ${language} was ${headers[0]}`);
        if (primary === 'en-US') assert.equal(first, 'en-us');
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
  }
});

test('browser closes itself and removes its profile when the process receives SIGINT', async () => {
  const script = `
    import { launchBrowser } from './browser.mjs';
    const browser = await launchBrowser();
    const page = await browser.open('data:text/html,<h1 id="ok">ok</h1>');
    if ((await page.evaluate("document.querySelector('#ok').textContent")) !== 'ok') process.exit(2);
    console.log(JSON.stringify({ pid: browser.pid, profile: browser.profileDir }));
    setInterval(() => {}, 1000);
    ${process.platform === 'win32' ? "setTimeout(() => process.emit('SIGINT'), 100);" : ''}
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  let err = '';
  let signalled = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    out += chunk;
    if (!signalled && out.includes('\n') && process.platform !== 'win32') {
      signalled = true;
      child.kill('SIGINT');
    }
  });
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let timeoutTimer;
  const timeout = new Promise((resolve) => {
    timeoutTimer = setTimeout(() => resolve('timeout'), 15_000);
  });
  const result = await Promise.race([exit, timeout]);
  clearTimeout(timeoutTimer);
  if (result === 'timeout') {
    child.kill();
    assert.fail(`SIGINT child did not exit; stdout=${out} stderr=${err}`);
  }
  assert.equal(result.code, 130, `child exit ${JSON.stringify(result)}; stderr=${err}`);
  const info = JSON.parse(out.trim().split('\n')[0]);
  assert.equal(await processGone(info.pid), true, 'the browser process is gone after SIGINT');
  assert.equal(fs.existsSync(info.profile), false, 'the temporary profile is removed after SIGINT');
});

test('startUrlServer waits for an app that prints its URL with --port 0 and stops it', async () => {
  const script = `
    const http = require('node:http');
    const server = http.createServer((req, res) => res.end('ok ' + req.url));
    server.listen(0, '127.0.0.1', () => console.log('ready at http://127.0.0.1:' + server.address().port + '/'));
  `;
  const app = await startUrlServer(process.execPath, ['-e', script, '--', '--port', '0'], { timeoutMs: 5000, name: 'url-app' });
  try {
    assert.equal(typeof app.port, 'number');
    assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await fetch(app.url + 'hello');
    assert.equal(await res.text(), 'ok /hello');
    assert.notEqual(app.pid, undefined);
  } finally {
    await app.stop();
  }
  await assert.rejects(waitForPort(app.port, { timeoutMs: 100 }), /nothing answered/);
});
