// Decodes the official Opus test vectors at 48 and 16 kHz and compares them as RFC 6716, section 6.1 asks.
//   node tools/e2e/opus_vectors.mjs DIR [NUMBER...]
// DIR holds testvector01.bit, .dec and m.dec up to 12, from
// https://opus-codec.org/static/testvectors/opus_testvectors-rfc8251.tar.gz (75 MB, so not in here).
// The comparison is that of `opus_compare.c` in the RFC's appendix (see THIRD-PARTY-NOTICES.md).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from './apps_helper.mjs';

const BANDS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 68, 80, 96, 120, 156, 200];
const FREQUENCIES = 200;
const WINDOW = 480;
const STEP = 120;
const AT_ONCE = 6;

const run = promisify(execFile);

/** What a transform of `size` complex values needs: the window before it, the turns, and for each step
 * what to add up, with which turn, for every place of the result. */
function plan(size, factors) {
  const of = (f) => Float64Array.from({ length: size }, (_, i) => f(i));
  const steps = [];
  for (let done = 1; factors.length > 0;) {
    const factor = factors.shift();
    const left = size / done / factor;
    const from = new Uint16Array(size * factor);
    const turn = new Uint16Array(size * factor);
    for (let block = 0, at = 0; block < left; block++) {
      for (let k = 0; k < done * factor; k++) {
        for (let part = 0; part < factor; part++, at++) {
          from[at] = (block + part * left) * done + (k % done);
          turn[at] = (part * k * left) % size;
        }
      }
    }
    steps.push({ factor, from, turn });
    done *= factor;
  }
  return {
    size,
    steps,
    window: of((i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1))),
    cosines: of((i) => Math.cos((2 * Math.PI * i) / size)),
    sines: of((i) => Math.sin((2 * Math.PI * i) / size)),
  };
}

/** By how many samples at 48 kHz there are for each one. */
const plans = { 1: plan(WINDOW, [2, 2, 2, 2, 2, 3, 5]), 3: plan(WINDOW / 3, [2, 2, 2, 2, 2, 5]) };

/** The discrete Fourier transform of complex values. */
function transform({ size, steps, cosines, sines }, re, im) {
  for (const { factor, from, turn } of steps) {
    const outRe = new Float64Array(size);
    const outIm = new Float64Array(size);
    for (let i = 0, at = 0; i < size; i++) {
      for (let part = 0; part < factor; part++, at++) {
        const [a, b, c, s] = [re[from[at]], im[from[at]], cosines[turn[at]], sines[turn[at]]];
        outRe[i] += a * c + b * s;
        outIm[i] += b * c - a * s;
      }
    }
    re = outRe;
    im = outIm;
  }
  return [re, im];
}

/** The power of each frequency, frame and channel of interleaved `samples`, one for `every` at 48 kHz. */
function spectrum(samples, channels, frames, every) {
  const power = new Float32Array(frames * FREQUENCIES * channels);
  const { size, window } = plans[every];
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const step = STEP / every;
  const scale = every ** 2 / 4;
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < size; i++) {
      re[i] = window[i] * samples[(f * step + i) * channels];
      im[i] = channels === 2 ? window[i] * samples[(f * step + i) * channels + 1] : 0;
    }
    const [a, b] = transform(plans[every], re, im);
    for (let k = 0; k < Math.min(FREQUENCIES, size / 2); k++) {
      const mirror = (size - k) % size;
      const at = (f * FREQUENCIES + k) * channels;
      // Two real signals went in as one complex one.
      power[at] = ((a[k] + a[mirror]) ** 2 + (b[k] - b[mirror]) ** 2) * scale + 100000;
      if (channels === 2) power[at + 1] = ((b[k] + b[mirror]) ** 2 + (a[mirror] - a[k]) ** 2) * scale + 100000;
    }
  }
  return power;
}

/** The quality metric of `opus_compare`: 100 is the same signal, and below 0 fails. `decoded` has one
 * sample for `every` ones of `reference`. */
export function quality(reference, decoded, channels, every = 1) {
  if (reference.length !== decoded.length * every) throw new Error(`${decoded.length * every} samples instead of ${reference.length}`);
  const frames = Math.floor((reference.length / channels - WINDOW + STEP) / STEP);
  const x = spectrum(reference, channels, frames, 1);
  const y = spectrum(decoded, channels, frames, every);
  const bandCount = BANDS.length - 1;
  // At 16 kHz the last 300 Hz don't count, because filters may end there in different ways.
  const compared = every === 1 ? BANDS.at(-1) : 77;
  let before = null;
  for (let f = 0; f < frames; f++) {
    const energy = Array.from({ length: channels }, () => new Float64Array(bandCount));
    for (let c = 0; c < channels; c++) {
      const e = energy[c];
      for (let b = 0; b < bandCount; b++) {
        for (let k = BANDS[b]; k < BANDS[b + 1]; k++) e[b] += x[(f * FREQUENCIES + k) * channels + c];
        e[b] /= BANDS[b + 1] - BANDS[b];
      }
      // What one frequency hides of its neighbors, and one moment of the next.
      for (let b = 1; b < bandCount; b++) e[b] += 0.1 * e[b - 1];
      for (let b = bandCount - 2; b >= 0; b--) e[b] += 0.03 * e[b + 1];
      if (before) for (let b = 0; b < bandCount; b++) e[b] += 0.5 * before[c][b];
    }
    if (channels === 2) {
      for (let b = 0; b < bandCount; b++) {
        const [left, right] = [energy[0][b], energy[1][b]];
        energy[0][b] += 0.01 * right;
        energy[1][b] += 0.01 * left;
      }
    }
    for (let c = 0; c < channels; c++) {
      for (let b = 0; b < bandCount; b++) {
        for (let k = BANDS[b]; k < BANDS[b + 1]; k++) {
          const at = (f * FREQUENCIES + k) * channels + c;
          x[at] += 0.1 * energy[c][b];
          y[at] += 0.1 * energy[c][b];
        }
      }
    }
    before = energy;
  }
  let error = 0;
  const row = FREQUENCIES * channels;
  for (let f = frames - 1; f >= 0; f--) {
    let frameError = 0;
    for (let b = 0; b < bandCount; b++) {
      let bandError = 0;
      for (let k = BANDS[b]; k < Math.min(BANDS[b + 1], compared); k++) {
        for (let c = 0; c < channels; c++) {
          const at = f * row + k * channels + c;
          // The mean of two frames makes the comparison a little less strict.
          const a = x[at] + (f > 0 ? x[at - row] : 0);
          const d = y[at] + (f > 0 ? y[at - row] : 0);
          let e = d / a - Math.log(d / a) - 1;
          // SILK and CELT meet here, and the filters may differ.
          if (k >= 79 && k <= 81) e *= 0.1;
          if (k === 80) e *= 0.1;
          bandError += e;
        }
      }
      bandError /= (BANDS[b + 1] - BANDS[b]) * channels;
      frameError += bandError * bandError;
    }
    error += (frameError / bandCount) ** 4;
  }
  return 100 * (1 - (0.5 * Math.log(1 + (error / frames) ** (1 / 16))) / Math.log(1.13));
}

export function readPcm(file) {
  const bytes = fs.readFileSync(file);
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

/** Both reference outputs have two channels. A mono decoder is compared with their mean. */
function readReference(file, channels) {
  const samples = readPcm(file);
  if (channels === 2) return samples;
  return Float32Array.from({ length: samples.length / 2 }, (_, i) => (samples[2 * i] + samples[2 * i + 1]) / 2);
}

/** Decodes one vector and returns the line to print, which starts with PASS or FAIL. */
async function tryVector(dir, number, channels, rate) {
  const name = path.join(dir, `testvector${String(number).padStart(2, '0')}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-vector-'));
  const output = path.join(temp, 'decoded.pcm');
  const began = performance.now();
  const { stdout } = await run(buildApp('opus_decode'), [`${name}.bit`, output, String(channels), String(rate)]);
  const seconds = ((performance.now() - began) / 1000).toFixed(1);
  const decoded = readPcm(output);
  fs.rmSync(temp, { recursive: true });
  // RFC 8251, section 11: matching one of the two is enough.
  const every = 48000 / rate;
  let best = quality(readReference(`${name}.dec`, channels), decoded, channels, every);
  if (best < 0) best = Math.max(best, quality(readReference(`${name}m.dec`, channels), decoded, channels, every));
  const wrong = stdout.trim().split('\n').filter((line) => !line.trim().endsWith('wrong_range=0'));
  const verdict = best >= 0 && wrong.length === 0 ? 'PASS' : 'FAIL';
  const kind = channels === 1 ? 'mono  ' : 'stereo';
  return `${verdict} ${number} ${kind} ${rate / 1000} kHz quality ${best.toFixed(1)}, decoded in ${seconds} s${wrong.map((line) => `\n     ${line}`).join('')}`;
}

/** Runs this file again for each vector, a few at once, because one process compares on one core. */
async function tryAll(dir, numbers) {
  process.env.OPUS_DECODE_EXE = buildApp('opus_decode');
  const jobs = numbers.flatMap((number) => [48000, 16000].flatMap((rate) => [[number, 1, rate], [number, 2, rate]]));
  const results = jobs.map(() => '');
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = jobs.findIndex(Boolean); next >= 0; next = jobs.findIndex(Boolean)) {
      const job = jobs[next];
      jobs[next] = null;
      results[next] = (await run(process.execPath, [import.meta.filename, '--one', dir, ...job.map(String)])).stdout.trim();
    }
  }));
  return results;
}

if (process.argv[2] === '--one') {
  const [dir, number, channels, rate] = process.argv.slice(3);
  console.log(await tryVector(dir, Number(number), Number(channels), Number(rate)));
} else if (process.argv[1] === import.meta.filename) {
  const [dir, ...numbers] = process.argv.slice(2);
  const wanted = numbers.length > 0 ? numbers.map(Number) : Array.from({ length: 12 }, (_, i) => i + 1);
  const results = await tryAll(dir, wanted);
  console.log(results.join('\n'));
  process.exitCode = results.every((line) => line.startsWith('PASS')) ? 0 : 1;
}
