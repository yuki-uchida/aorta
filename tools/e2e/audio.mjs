// 16-bit mono WAV, raw PCM, test sounds and measurements. No dependencies.

export const DEFAULT_SAMPLE_RATE = 16000;

/** Samples in a duration of milliseconds, rounded to the nearest sample. */
export function samplesForMs(durationMs, sampleRate = DEFAULT_SAMPLE_RATE) {
  return Math.max(0, Math.round((durationMs / 1000) * sampleRate));
}

/** Encode float samples in [-1, 1] as little-endian 16-bit PCM. */
export function encodePcm16(samples) {
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out.writeInt16LE(Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), i * 2);
  }
  return out;
}

/** Decode little-endian 16-bit PCM into float samples in [-1, 1). */
export function decodePcm16(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length % 2 !== 0) throw new Error('PCM16 byte length must be even');
  const out = new Float32Array(bytes.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(i * 2) / 0x8000;
  return out;
}

/** Wrap float samples in a 44-byte RIFF/WAVE header for 16-bit mono PCM. */
export function encodeWav(samples, { sampleRate = DEFAULT_SAMPLE_RATE } = {}) {
  const data = encodePcm16(samples);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Read a 16-bit mono RIFF/WAVE file. Anything else is an error. */
export function decodeWav(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let fmt = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > bytes.length) throw new Error('truncated fmt chunk');
      fmt = {
        audioFormat: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        sampleRate: bytes.readUInt32LE(body + 4),
        bitsPerSample: bytes.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (size > bytes.length - body) throw new Error('truncated data chunk');
      data = bytes.subarray(body, body + size);
    }
    offset = body + size + (size & 1);
  }
  if (!fmt) throw new Error('WAV has no fmt chunk');
  if (!data) throw new Error('WAV has no data chunk');
  if (fmt.audioFormat !== 1 || fmt.channels !== 1 || fmt.bitsPerSample !== 16) {
    throw new Error(`unsupported WAV format: format=${fmt.audioFormat} channels=${fmt.channels} bits=${fmt.bitsPerSample}`);
  }
  if (!Number.isInteger(fmt.sampleRate) || fmt.sampleRate <= 0) throw new Error('WAV has an invalid sample rate');
  if (data.length % 2 !== 0) throw new Error('WAV data length is not a whole number of samples');
  return { sampleRate: fmt.sampleRate, channels: 1, bitsPerSample: 16, samples: decodePcm16(data) };
}

/** A window of zeros. */
export function silence(durationMs, { sampleRate = DEFAULT_SAMPLE_RATE } = {}) {
  return new Float32Array(samplesForMs(durationMs, sampleRate));
}

/** A sine wave with optional linear fades at both ends. */
export function tone(freqHz, durationMs, { sampleRate = DEFAULT_SAMPLE_RATE, amplitude = 0.5, phase = 0, fadeMs = 0 } = {}) {
  const n = samplesForMs(durationMs, sampleRate);
  const out = new Float32Array(n);
  const fade = Math.min(samplesForMs(fadeMs, sampleRate), Math.floor(n / 2));
  for (let i = 0; i < n; i++) {
    let gain = amplitude;
    if (fade > 0) {
      if (i < fade) gain *= i / fade;
      else if (i >= n - fade) gain *= (n - 1 - i) / fade;
    }
    out[i] = gain * Math.sin((2 * Math.PI * freqHz * i) / sampleRate + phase);
  }
  return out;
}

/**
 * Speech-like sound: a 120 Hz buzz of harmonics under a 4 Hz envelope, cut into
 * voiced stretches of `voicedMs` separated by `pauseMs` of silence. It is loud
 * enough for an energy-based speech detector to fire and silent between phrases.
 */
export function speechLike(
  durationMs,
  { sampleRate = DEFAULT_SAMPLE_RATE, amplitude = 0.5, voicedMs = 700, pauseMs = 300, envelopeHz = 4, f0 = 120 } = {},
) {
  const n = samplesForMs(durationMs, sampleRate);
  const out = new Float32Array(n);
  const period = voicedMs + pauseMs;
  const harmonics = 16;
  let norm = 0;
  for (let k = 1; k <= harmonics; k++) norm += 1 / k;
  const edge = Math.min(samplesForMs(10, sampleRate), Math.floor(samplesForMs(voicedMs, sampleRate) / 2));
  for (let i = 0; i < n; i++) {
    const tSec = i / sampleRate;
    const inPeriod = (tSec * 1000) % period;
    if (inPeriod >= voicedMs) continue;
    let buzz = 0;
    for (let k = 1; k <= harmonics; k++) buzz += Math.sin(2 * Math.PI * k * f0 * tSec) / k;
    buzz /= norm;
    const envelope = 0.6 + 0.4 * Math.sin(2 * Math.PI * envelopeHz * tSec);
    let edgeGain = 1;
    if (edge > 0) {
      if (inPeriod < edge) edgeGain = inPeriod / edge;
      else if (inPeriod > voicedMs - edge) edgeGain = (voicedMs - inPeriod) / edge;
    }
    out[i] = amplitude * envelope * edgeGain * buzz * 2.2;
  }
  return out;
}

/** Root-mean-square amplitude of a window of samples. */
export function rms(samples) {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Loudness of a window in dBFS; -Infinity for digital silence. */
export function loudnessDb(samples) {
  const r = rms(samples);
  return r > 0 ? 20 * Math.log10(r) : -Infinity;
}

/**
 * Power of one frequency in a window, estimated with a Hann-windowed Goertzel
 * filter. A sine of amplitude A gives about A^2, so powers compare directly.
 */
export function goertzelPower(samples, freqHz, sampleRate = DEFAULT_SAMPLE_RATE) {
  const n = samples.length;
  if (n === 0) return 0;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1 || 1));
    sumW += w;
    const s = samples[i] * w + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  if (sumW === 0) return 0;
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.max(0, (power * 4) / (sumW * sumW));
}

function nextPowerOfTwo(n) {
  let size = 1;
  while (size < n) size *= 2;
  return size;
}

function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/**
 * Strongest frequency in a window, in Hz. With `candidates` it compares those
 * (Goertzel); without, it runs a Hann-windowed FFT and interpolates the peak.
 */
export function strongestFrequency(samples, { sampleRate = DEFAULT_SAMPLE_RATE, candidates, minHz = 50, maxHz = sampleRate / 2 - 50 } = {}) {
  if (samples.length < 2) throw new Error('need at least two samples');
  if (candidates && candidates.length > 0) {
    let best = candidates[0];
    let bestPower = -Infinity;
    for (const freq of candidates) {
      const power = goertzelPower(samples, freq, sampleRate);
      if (power > bestPower) {
        bestPower = power;
        best = freq;
      }
    }
    return best;
  }
  const n = samples.length;
  const size = nextPowerOfTwo(n);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) re[i] = samples[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1 || 1)));
  fftInPlace(re, im);
  const first = Math.max(1, Math.ceil((minHz * size) / sampleRate));
  const last = Math.min(size / 2 - 1, Math.floor((maxHz * size) / sampleRate));
  let peak = first;
  let peakMag = -1;
  for (let k = first; k <= last; k++) {
    const mag = Math.hypot(re[k], im[k]);
    if (mag > peakMag) {
      peakMag = mag;
      peak = k;
    }
  }
  const magAt = (k) => (k >= 0 && k <= size / 2 ? Math.hypot(re[k], im[k]) : 0);
  const a = magAt(peak - 1);
  const b = peakMag;
  const c = magAt(peak + 1);
  const denom = a - 2 * b + c;
  const delta = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
  return ((peak + Math.max(-0.5, Math.min(0.5, delta))) * sampleRate) / size;
}
