// Microphone utterances A and B for interruption benchmarks, with deterministic synthetic fallback for tests.
import fs from 'node:fs';
import path from 'node:path';
import { inWork } from '../work.mjs';
import { FRAME_IN, RATE_IN, parseWavPcm16, speechSignature, synthesizeTonePcm16 } from './protocol.mjs';

const power = (pcm) => pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length;

function trimFrames(pcm, floor = 330) {
  const loud = (from) => power(pcm.subarray(from, from + FRAME_IN)) > floor * floor;
  let first = 0;
  while (first + FRAME_IN <= pcm.length && !loud(first)) first += FRAME_IN;
  let last = Math.floor(pcm.length / FRAME_IN) * FRAME_IN;
  while (last - FRAME_IN > first && !loud(last - FRAME_IN)) last -= FRAME_IN;
  return pcm.subarray(first, last);
}

/** Pads `samples` to whole 20 ms frames and adds quiet room hiss (+/- 6 LSB) matching callers/speech.mjs. */
function withRoomHiss(samples, seed = 1) {
  const frames = Math.max(1, Math.ceil(samples.length / FRAME_IN));
  const out = new Int16Array(frames * FRAME_IN);
  let noise = seed;
  for (let i = 0; i < out.length; i++) {
    noise = (noise * 1103515245 + 12345) & 0x7fffffff;
    const base = samples[i] ?? 0;
    out[i] = Math.max(-32768, Math.min(32767, base + ((noise >> 16) % 13) - 6));
  }
  return out;
}

/** Quiet 20 ms frame with subtle room hiss. */
export function quietFrame(seed = 17) {
  return withRoomHiss(new Int16Array(FRAME_IN), seed);
}

function concatInt16(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Int16Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Pure-JS speech-like fallback fixtures (distinct envelopes and durations) for unit/integration tests. */
export function syntheticUtterances() {
  const make = (syllables) =>
    concatInt16(
      syllables.flatMap(([hz, onMs, offMs]) => {
        const parts = [synthesizeTonePcm16(hz, onMs, RATE_IN, 0.28, 12)];
        if (offMs > 0) parts.push(new Int16Array(Math.round((offMs * RATE_IN) / 1000)));
        return parts;
      }),
    );
  const aPcm = withRoomHiss(make([[260, 420, 100], [310, 480, 120], [280, 440, 0]]), 1);
  const bPcm = withRoomHiss(make([[320, 340, 80], [290, 560, 90], [350, 480, 80], [270, 620, 0]]), 2);
  return {
    aPcm,
    bPcm,
    quiet: quietFrame(),
    sigA: speechSignature(aPcm, RATE_IN),
    sigB: speechSignature(bPcm, RATE_IN),
    source: 'synthetic',
  };
}

/** Loads recorded `ask.wav` and `barge.wav` from `soundDir` (falling back to synthetic fixtures if missing). */
export function loadUtterances(soundDir = inWork('agent/sound')) {
  const askPath = path.join(soundDir, 'ask.wav');
  const bargePath = path.join(soundDir, 'barge.wav');
  if (!fs.existsSync(askPath) || !fs.existsSync(bargePath)) {
    return syntheticUtterances();
  }
  const ask = parseWavPcm16(fs.readFileSync(askPath));
  const barge = parseWavPcm16(fs.readFileSync(bargePath));
  if (ask.sampleRate !== RATE_IN || barge.sampleRate !== RATE_IN) {
    throw new Error(`expected ${RATE_IN} Hz WAV fixtures, got ask=${ask.sampleRate} barge=${barge.sampleRate}`);
  }
  const aPcm = withRoomHiss(trimFrames(ask.samples), 1);
  const bPcm = withRoomHiss(trimFrames(barge.samples), 2);
  return {
    aPcm,
    bPcm,
    quiet: quietFrame(),
    sigA: speechSignature(aPcm, RATE_IN),
    sigB: speechSignature(bPcm, RATE_IN),
    source: 'recorded',
  };
}

/** Writes raw 16 kHz PCM segment files for Python and Opus packet builders. */
export function writeInterruptPcm(soundDir = inWork('agent/sound')) {
  fs.mkdirSync(soundDir, { recursive: true });
  const { aPcm, bPcm, quiet } = loadUtterances(soundDir);
  const silence1s = new Int16Array(RATE_IN);
  for (let i = 0; i < 50; i++) silence1s.set(quiet, i * FRAME_IN);
  fs.writeFileSync(path.join(soundDir, 'interrupt_a.pcm'), Buffer.from(aPcm.buffer, aPcm.byteOffset, aPcm.byteLength));
  fs.writeFileSync(path.join(soundDir, 'interrupt_b.pcm'), Buffer.from(bPcm.buffer, bPcm.byteOffset, bPcm.byteLength));
  fs.writeFileSync(
    path.join(soundDir, 'interrupt_silence.pcm'),
    Buffer.from(silence1s.buffer, silence1s.byteOffset, silence1s.byteLength),
  );
  return { aFrames: aPcm.length / FRAME_IN, bFrames: bPcm.length / FRAME_IN };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('audio.mjs')) {
  const dir = process.argv[2] ?? inWork('agent/sound');
  writeInterruptPcm(dir);
}
