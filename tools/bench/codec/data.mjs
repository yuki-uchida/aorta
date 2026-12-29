// node data.mjs OURS : from the recordings of `speak.ps1` makes what the contestants read, in BENCH_WORK/codec/data. OURS is
// the build of ours that writes the CELT packets.
// The speech gets a noise of one step of 16 bits: Windows leaves exact zeroes between sentences, which our
// encoder, unlike a microphone, never meets, and writes as 3 bytes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { contestantOf, inCodec, newestRival, pathOf } from './contestants.mjs';

const OURS = process.argv[2];
const SECONDS = 30;

function samplesOf(file, rate) {
  const wav = fs.readFileSync(file);
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString('latin1', at, at + 4) === 'data') {
      if (size < SECONDS * rate * 2) throw new Error(`${file} is shorter than ${SECONDS} s`);
      return Array.from({ length: SECONDS * rate }, (_, i) => wav.readInt16LE(at + 8 + i * 2));
    }
    at += 8 + size + (size & 1);
  }
  throw new Error(`${file} has no data`);
}

for (const [name, rate] of [['speech16', 16000], ['speech48', 48000]]) {
  let seed = 1;
  const out = new Float32Array(samplesOf(inCodec('data', `${name}.wav`), rate).map((x) => {
    seed = (seed * 48271) % 2147483647;
    return Math.max(-32768, Math.min(32767, x + (seed % 3) - 1)) / 32768;
  }));
  fs.writeFileSync(inCodec('data', `${name}.f32`), Buffer.from(out.buffer));
}

/** One pass of a contestant from one file to another. */
function once(name, does, input, output, env = {}) {
  execFileSync(pathOf(name), [does, input, output], { env: { ...process.env, ...contestantOf(name).env, ...env } });
}

const data = (file) => inCodec('data', file);
// Celt at 32 kbit/s from our encoder, silk or hybrid at 24 kbit/s from libopus, and G.722.
once(OURS, 'opus_encode', data('speech16.f32'), data('celt32.opk'));
once(newestRival('libopus_voip_c10'), 'opus_encode', data('speech16.f32'), data('silk24.opk'), { OPUS_BITRATE: '24000' });
once(OURS, 'g722_encode', data('speech16.f32'), data('speech.g722'));

for (const file of ['celt32.opk', 'silk24.opk']) {
  const bytes = fs.readFileSync(data(file));
  const configs = new Map();
  for (let at = 0; at < bytes.length; at += 2 + bytes.readUInt16LE(at)) {
    const config = bytes[at + 2] >> 3;
    configs.set(config, (configs.get(config) ?? 0) + 1);
  }
  // RFC 6716, table 2: up to 11 is SILK, 12 to 15 hybrid, 16 and more CELT.
  console.log(file, 'packets by configuration', Object.fromEntries(configs));
}
