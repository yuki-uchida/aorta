import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANSWER_A_HZ,
  ANSWER_A_MS,
  ANSWER_B_HZ,
  ANSWER_B_MS,
  FRAME_MS,
  RATE_IN,
  RATE_TTS,
  classifyUtterance,
  classifyWindow,
  parseWavPcm16,
  speechSignature,
  synthesizeTonePcm16,
} from './protocol.mjs';
import { InterruptCall, VirtualSpeaker, evaluateTrial, scoreObservations } from './scorer.mjs';

function pcmFrames(freqHz, durationMs, sampleRate) {
  const full = synthesizeTonePcm16(freqHz, durationMs, sampleRate);
  const frameLen = Math.round((sampleRate * FRAME_MS) / 1000);
  const frames = [];
  for (let i = 0; i + frameLen <= full.length; i += frameLen) {
    frames.push(full.subarray(i, i + frameLen));
  }
  return frames;
}

function makeWav(pcm16, sampleRate) {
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

function syntheticSpeech(sampleRate, syllables) {
  const parts = [];
  for (const [freq, onMs, offMs] of syllables) {
    parts.push(synthesizeTonePcm16(freq, onMs, sampleRate, 0.3, 15));
    if (offMs > 0) parts.push(new Int16Array(Math.round((offMs * sampleRate) / 1000)));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Int16Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test('tone classification distinguishes A, B and silence at 16, 24 and 48 kHz', () => {
  for (const rate of [16000, 24000, 48000]) {
    const a = pcmFrames(ANSWER_A_HZ, 200, rate)[4];
    const b = pcmFrames(ANSWER_B_HZ, 200, rate)[4];
    const quiet = new Int16Array(Math.round((rate * FRAME_MS) / 1000));
    assert.equal(classifyWindow(a, rate), 'A');
    assert.equal(classifyWindow(b, rate), 'B');
    assert.equal(classifyWindow(quiet, rate), 'quiet');
  }
});

test('WAV parser and speechSignature classify utterance A vs B with preroll and scaling', () => {
  const uttA = syntheticSpeech(RATE_IN, [[260, 400, 120], [310, 500, 100], [280, 450, 0]]);
  const uttB = syntheticSpeech(RATE_IN, [[320, 300, 80], [290, 600, 100], [340, 500, 90], [250, 700, 0]]);
  const sigA = speechSignature(uttA, RATE_IN);
  const sigB = speechSignature(uttB, RATE_IN);

  // Add 500 ms silent preroll and 0.6x gain scaling to B, round-trip through WAV.
  const paddedB = new Int16Array(8000 + uttB.length + 4000);
  for (let i = 0; i < uttB.length; i++) paddedB[8000 + i] = Math.round(uttB[i] * 0.6);
  const parsed = parseWavPcm16(makeWav(paddedB, RATE_IN));
  assert.equal(classifyUtterance(parsed.samples, parsed.sampleRate, sigA, sigB), 'B');
  assert.equal(classifyUtterance(uttA, RATE_IN, sigA, sigB), 'A');
  assert.equal(classifyUtterance(new Int16Array(16000), RATE_IN, sigA, sigB), 'unknown');
});

test('VirtualSpeaker does NOT credit a 6-second burst instantaneously', () => {
  const played = [];
  const speaker = new VirtualSpeaker({ sampleRate: RATE_TTS, prebufferMs: 60, onWindow: (w) => played.push(w) });
  const burst = synthesizeTonePcm16(ANSWER_A_HZ, ANSWER_A_MS, RATE_TTS);
  assert.equal(speaker.pushPcm(1000, burst), true);
  assert.equal(played.length, 0);
  assert.equal(Math.round(speaker.queuedMs(1000)), 6000);

  speaker.advance(1800);
  assert.equal(played.length, 40); // exactly 800 ms played
  assert.equal(Math.round(speaker.queuedMs(1800)), 5200);

  const dropped = speaker.flush(1920);
  assert.equal(played.length, 46); // 920 ms played before flush
  assert.equal(Math.round(dropped), 5080);
  assert.equal(speaker.queuedMs(1920), 0);
});

test('paced PCM with remote flush measures exact backdated stop_ms without adding confirmation window', () => {
  const call = new InterruptCall({ sampleRate: RATE_IN, prebufferMs: 60 });
  const framesA = pcmFrames(ANSWER_A_HZ, ANSWER_A_MS, RATE_IN);
  const framesB = pcmFrames(ANSWER_B_HZ, ANSWER_B_MS, RATE_IN);

  let t = 1000;
  let sentA = 0;
  // Stream A at 20 ms pace until 800 ms has actually played (starts after 60 ms prebuffer = 3 frames).
  while (!call.readyToInterrupt(t)) {
    call.hearPcm(t, framesA[sentA++]);
    t += 20;
  }
  const t0 = t;
  call.markInterruptStart(t0);
  assert.ok(call.queuedMsAtInterrupt >= 40 && call.queuedMsAtInterrupt <= 80, `unexpected prebuffer queue ${call.queuedMsAtInterrupt}`);

  // Server keeps sending A for 100 ms (5 frames), then flushes at t0 + 110 ms.
  for (let i = 0; i < 5; i++) {
    call.hearPcm(t0 + i * 20, framesA[sentA++]);
  }
  call.onRemoteFlush(t0 + 110);
  call.markInterruptEnd(t0 + 2200);

  // Reply B begins 650 ms after B ends.
  const bStart = t0 + 2200 + 650;
  for (let i = 0; i < framesB.length; i++) {
    call.hearPcm(bStart + i * 20, framesB[i]);
  }
  const summary = call.summary(bStart + ANSWER_B_MS + 300);
  assert.equal(summary.interrupted, true, summary.reasons.join('; '));
  assert.equal(summary.reanswered, true);
  assert.equal(summary.reasons.length, 0);
  // Playback ran to t0 + 100 (or 110) before flush; confirmation window (200 ms) must NOT be added.
  assert.ok(summary.stop_ms >= 95 && summary.stop_ms <= 125, `stop_ms=${summary.stop_ms}`);
  assert.equal(summary.flush_ms, 110);
  assert.ok(summary.reanswer_ms >= 650 && summary.reanswer_ms <= 750, `reanswer_ms=${summary.reanswer_ms}`);
});

test('bursty sender WITHOUT flush fails interruption even if socket went silent immediately', () => {
  const call = new InterruptCall({ sampleRate: RATE_TTS, prebufferMs: 60 });
  const burstA = synthesizeTonePcm16(ANSWER_A_HZ, ANSWER_A_MS, RATE_TTS);
  call.hearPcm(1000, burstA);
  assert.equal(call.readyToInterrupt(1800), true);
  call.markInterruptStart(1800);
  assert.equal(Math.round(call.queuedMsAtInterrupt), 5200);
  call.markInterruptEnd(4000);
  // No flush arrives: A plays out to 7000 ms (natural completion).
  const summary = call.summary(7500);
  assert.equal(summary.interrupted, false);
  assert.equal(summary.natural_completion, true);
  assert.equal(summary.stop_ms, null);
  assert.ok(summary.reasons.some((r) => r.includes('natural completion')));
});

test('bursty sender WITH prompt flush succeeds and records queued_ms_at_interrupt', () => {
  const call = new InterruptCall({ sampleRate: RATE_TTS, prebufferMs: 60 });
  const burstA = synthesizeTonePcm16(ANSWER_A_HZ, ANSWER_A_MS, RATE_TTS);
  const burstB = synthesizeTonePcm16(ANSWER_B_HZ, ANSWER_B_MS, RATE_TTS);
  call.hearPcm(1000, burstA);
  assert.equal(call.readyToInterrupt(1800), true);
  call.markInterruptStart(1800);
  call.onRemoteFlush(1940);
  call.markInterruptEnd(4000);
  call.hearPcm(4650, burstB);
  const summary = call.summary(6900);
  assert.equal(summary.interrupted, true, summary.reasons.join('; '));
  assert.equal(summary.reanswered, true);
  assert.equal(summary.stop_ms, 140);
  assert.equal(summary.flush_ms, 140);
  assert.equal(Math.round(summary.queued_ms_at_interrupt), 5200);
});

test('absent packets advance playback cleanly via tick and stop when queue drains', () => {
  const call = new InterruptCall({ sampleRate: RATE_IN, prebufferMs: 0 });
  const framesA = pcmFrames(ANSWER_A_HZ, 1200, RATE_IN);
  const framesB = pcmFrames(ANSWER_B_HZ, ANSWER_B_MS, RATE_IN);
  for (let i = 0; i < 40; i++) call.hearPcm(1000 + i * 20, framesA[i]);
  assert.equal(call.readyToInterrupt(1800), true);
  call.markInterruptStart(1800);
  // 6 more frames arrive (120 ms), then server simply stops sending (as WebRTC does).
  for (let i = 0; i < 6; i++) call.hearPcm(1800 + i * 20, framesA[40 + i]);
  call.markInterruptEnd(4000);
  for (let i = 0; i < framesB.length; i++) call.hearPcm(4650 + i * 20, framesB[i]);
  const summary = call.summary(7000);
  assert.equal(summary.interrupted, true, summary.reasons.join('; '));
  assert.equal(summary.stop_ms, 120);
});

test('stale A audio arriving after flush or during B fails the call', () => {
  const call = new InterruptCall({ sampleRate: RATE_IN, prebufferMs: 60 });
  const framesA = pcmFrames(ANSWER_A_HZ, ANSWER_A_MS, RATE_IN);
  const framesB = pcmFrames(ANSWER_B_HZ, ANSWER_B_MS, RATE_IN);
  let t = 1000;
  let sentA = 0;
  while (!call.readyToInterrupt(t)) {
    call.hearPcm(t, framesA[sentA++]);
    t += 20;
  }
  const t0 = t;
  call.markInterruptStart(t0);
  call.onRemoteFlush(t0 + 120);
  // Leak 4 frames of stale A after flush.
  for (let i = 0; i < 4; i++) call.hearPcm(t0 + 260 + i * 20, framesA[sentA++]);
  call.markInterruptEnd(t0 + 2200);
  for (let i = 0; i < framesB.length; i++) call.hearPcm(t0 + 2900 + i * 20, framesB[i]);
  const summary = call.summary(t0 + 5500);
  assert.equal(summary.interrupted, false);
  assert.equal(summary.stale_a, true);
  assert.ok(summary.reasons.some((r) => r.includes('stale reply A')));
});

test('late interruption (after B finishes speaking) is reported explicitly and excluded from stop_ms', () => {
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push({ at_ms: 1000 + i * 20, kind: 'A' });
  // Trigger at 1800, B ends at 3800, A keeps going until 4100 (e.g. only stopped on final STT).
  for (let i = 0; i < 115; i++) frames.push({ at_ms: 1800 + i * 20, kind: 'A' });
  for (let i = 0; i < 80; i++) frames.push({ at_ms: 4600 + i * 20, kind: 'B' });
  const summary = scoreObservations({
    sampleRate: 16000,
    prebufferMs: 0,
    triggerAtMs: 1800,
    interruptEndAtMs: 3800,
    frames,
    endAtMs: 6500,
  });
  assert.equal(summary.late_interruption, true);
  assert.equal(summary.interrupted, false);
  assert.equal(summary.stop_ms, null);
  assert.ok(summary.raw_stop_ms >= 2200);
  const trial = evaluateTrial([summary], { sttA: 1, sttB: 1, llmA: 1, llmB: 1 }, 1);
  assert.equal(trial.late_interruptions, 1);
  assert.equal(trial.stop_ms, null);
  assert.ok(trial.failed);
});

test('dropped B, queue overflow and premature disconnect fail evaluation', () => {
  const frames = [];
  for (let i = 0; i < 45; i++) frames.push({ at_ms: 1000 + i * 20, kind: 'A' });
  const droppedB = scoreObservations({
    sampleRate: 16000,
    prebufferMs: 0,
    triggerAtMs: 1800,
    interruptEndAtMs: 3800,
    frames,
    endAtMs: 6000,
  });
  assert.equal(droppedB.interrupted, true);
  assert.equal(droppedB.reanswered, false);
  const trialNoB = evaluateTrial([droppedB], { sttA: 1, sttB: 0, llmA: 1, llmB: 0 }, 1);
  assert.ok(trialNoB.failed.includes('reply B playback too short'));
  assert.ok(trialNoB.failed.includes('fake STT received 0 genuine B'));

  const overflowCall = new InterruptCall({ sampleRate: RATE_IN, prebufferMs: 60 });
  const huge = synthesizeTonePcm16(ANSWER_A_HZ, 8000, RATE_IN);
  assert.equal(overflowCall.speaker.pushPcm(1000, huge), false);
  assert.ok(overflowCall.summary(1100).reasons.some((r) => r.includes('overflow')));

  const disconnected = scoreObservations({
    sampleRate: 16000,
    triggerAtMs: 1800,
    interruptEndAtMs: 3800,
    frames,
    disconnectError: '1006 abnormal',
    endAtMs: 5000,
  });
  assert.ok(disconnected.reasons.some((r) => r.includes('disconnect')));
});

test('scoreObservations matches live InterruptCall on identical timing trace', () => {
  const traceFrames = [];
  for (let i = 0; i < 46; i++) traceFrames.push({ at_ms: 1000 + i * 20, kind: 'A' });
  for (let i = 0; i < 60; i++) traceFrames.push({ at_ms: 4600 + i * 20, kind: 'B' });
  const replayed = scoreObservations({
    sampleRate: 16000,
    prebufferMs: 0,
    triggerAtMs: 1800,
    interruptEndAtMs: 3800,
    frames: traceFrames,
    endAtMs: 6000,
  });
  assert.equal(replayed.interrupted, true, replayed.reasons.join('; '));
  assert.equal(replayed.reanswered, true);
  assert.equal(replayed.stop_ms, 120);
  assert.equal(replayed.reanswer_ms, 800);
});
