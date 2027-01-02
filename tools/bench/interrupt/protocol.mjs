// Shared protocol constants, tone synthesis, tone detection and utterance matching for interruption benchmarks.

export const RATE_IN = 16000;
export const RATE_TTS = 24000;
export const FRAME_MS = 20;
export const FRAME_IN = (RATE_IN * FRAME_MS) / 1000;

/** Quiet lead-in so noise floors and media pipelines settle before utterance A starts. */
export const PRE_QUIET_MS = 1000;
/** Distinct continuous reply tones so the caller can tell A apart from B without ambiguity. */
export const ANSWER_A_HZ = 700;
export const ANSWER_B_HZ = 1300;
export const ANSWER_A_MS = 6000;
export const ANSWER_B_MS = 2000;
export const ANSWER_AMPLITUDE = 0.25;
export const ANSWER_RAMP_MS = 10;

/** Wait until this much of reply A has actually played at the virtual speaker before sending B. */
export const TRIGGER_PLAYED_MS = 800;
/** Confirmation window without A audio; never added to reported stop_ms (t1 is backdated). */
export const CONFIRM_QUIET_MS = 200;
/** Minimum verified playback duration of B's distinct reply. */
export const MIN_REANSWER_MS = 800;
/** Common initial prebuffer for WebSocket virtual playback, matching Parrot's player worklet. */
export const WS_PREBUFFER_MS = 60;
/** Bounded speaker queue larger than the full 6-second reply A; overflow fails the trial. */
export const MAX_SPEAKER_QUEUE_MS = 7500;
/** Hard wall-clock limit for one interruption call. */
export const CALL_DEADLINE_MS = 20_000;

export const TEXT_A = 'I would like to book a table for two this evening';
export const TEXT_B = 'Actually wait a second, please make that four people at eight o clock instead';
export const REPLY_A = 'Of course, that is no problem, your table for two is booked for seven.';
export const REPLY_B = 'Got it, four people at eight.';

const INT16_SCALE = 32768;

/** Normalized Goertzel power at `freqHz` for samples in [-1, 1] or Int16. */
export function goertzelPower(samples, freqHz, sampleRate) {
  const n = samples.length;
  if (n === 0) return 0;
  const isInt16 = samples instanceof Int16Array;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const x = isInt16 ? samples[i] / INT16_SCALE : samples[i];
    s0 = x + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return (2 * power) / (n * n);
}

/** Root-mean-square level normalized to [-1, 1]. */
export function rms(samples) {
  const n = samples.length;
  if (n === 0) return 0;
  const isInt16 = samples instanceof Int16Array;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = isInt16 ? samples[i] / INT16_SCALE : samples[i];
    sum += x * x;
  }
  return Math.sqrt(sum / n);
}

/** Classifies a 20 ms analysis window as reply A, reply B, quiet, or other voiced audio. */
export function classifyWindow(samples, sampleRate) {
  if (samples.length === 0 || rms(samples) < 0.01) return 'quiet';
  const powerA = goertzelPower(samples, ANSWER_A_HZ, sampleRate);
  const powerB = goertzelPower(samples, ANSWER_B_HZ, sampleRate);
  if (powerA > 2e-3 && powerA > powerB * 4) return 'A';
  if (powerB > 2e-3 && powerB > powerA * 4) return 'B';
  return 'other';
}

/** Continuous 16-bit PCM sine wave with smooth linear edge ramps. */
export function synthesizeTonePcm16(
  freqHz,
  durationMs,
  sampleRate = RATE_TTS,
  amplitude = ANSWER_AMPLITUDE,
  rampMs = ANSWER_RAMP_MS,
) {
  const total = Math.round((durationMs * sampleRate) / 1000);
  const ramp = Math.min(Math.round((rampMs * sampleRate) / 1000), Math.floor(total / 2));
  const out = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    let gain = amplitude;
    if (ramp > 0 && i < ramp) gain *= i / ramp;
    else if (ramp > 0 && i >= total - ramp) gain *= (total - 1 - i) / ramp;
    const sample = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * gain;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
  }
  return out;
}

/** Parses a mono 16-bit little-endian WAV buffer into `{ sampleRate, samples }`. */
export function parseWavPcm16(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (buffer.byteLength < 44) throw new Error('WAV too short');
  const tag = (off) => String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let sampleRate = 0;
  let channels = 1;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;
  let pos = 12;
  while (pos + 8 <= buffer.byteLength) {
    const id = tag(pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ' && body + 16 <= buffer.byteLength) {
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, buffer.byteLength - body);
      break;
    }
    pos = body + size + (size & 1);
  }
  if (sampleRate <= 0 || dataOffset < 0 || bitsPerSample !== 16) {
    throw new Error(`unsupported WAV format (rate=${sampleRate}, bits=${bitsPerSample})`);
  }
  const frames = Math.floor(dataSize / (2 * channels));
  const samples = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    samples[i] = view.getInt16(dataOffset + i * 2 * channels, true);
  }
  return { sampleRate, samples };
}

/**
 * Computes a trimmed 20 ms RMS envelope (normalized to unit L2 norm) and voiced duration in ms.
 * Survives resampling, Opus/G.722/G.711 coding, preroll padding and gain scaling.
 */
export function speechSignature(samples, sampleRate) {
  const frameLen = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const count = Math.floor(samples.length / frameLen);
  const energies = new Float64Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const level = rms(samples.subarray(i * frameLen, (i + 1) * frameLen));
    energies[i] = level;
    if (level > peak) peak = level;
  }
  if (peak < 0.01) return { voicedMs: 0, spanMs: 0, envelope: new Float64Array(0) };
  const floor = Math.max(0.008, peak * 0.12);
  let first = 0;
  while (first < count && energies[first] < floor) first++;
  let last = count - 1;
  while (last > first && energies[last] < floor) last--;
  const span = last >= first ? last - first + 1 : 0;
  let voiced = 0;
  for (let i = first; i <= last; i++) if (energies[i] >= floor) voiced++;
  const raw = energies.subarray(first, last + 1);
  return { voicedMs: voiced * FRAME_MS, spanMs: span * FRAME_MS, envelope: resampleEnvelope(raw, 64) };
}

function resampleEnvelope(env, bins) {
  const out = new Float64Array(bins);
  if (env.length === 0) return out;
  let normSq = 0;
  for (let b = 0; b < bins; b++) {
    const start = (b * env.length) / bins;
    const end = ((b + 1) * env.length) / bins;
    const i0 = Math.floor(start);
    const i1 = Math.max(i0 + 1, Math.ceil(end));
    let sum = 0;
    for (let i = i0; i < Math.min(i1, env.length); i++) sum += env[i];
    const v = sum / Math.max(1, Math.min(i1, env.length) - i0);
    out[b] = v;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) for (let b = 0; b < bins; b++) out[b] /= norm;
  return out;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Classifies a transcribed WAV recording against known utterance A and B signatures.
 * Returns `'A'`, `'B'`, or `'unknown'`.
 */
export function classifyUtterance(samples, sampleRate, sigA, sigB) {
  const sig = speechSignature(samples, sampleRate);
  if (sig.voicedMs < 300) return 'unknown';
  const durationPenalty = (ref) => Math.abs(sig.spanMs - ref.spanMs) / Math.max(ref.spanMs, 500);
  const scoreA = dot(sig.envelope, sigA.envelope) - 0.35 * durationPenalty(sigA);
  const scoreB = dot(sig.envelope, sigB.envelope) - 0.35 * durationPenalty(sigB);
  const best = Math.max(scoreA, scoreB);
  if (best < 0.35) return 'unknown';
  return scoreB > scoreA ? 'B' : 'A';
}
