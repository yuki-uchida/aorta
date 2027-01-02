// What every caller says, and what counts as an answer.
import fs from 'node:fs';
import { inWork } from '../work.mjs';

/** What a caller sends, and what the speech service of `fake_ai.mjs` returns. */
export const RATE = 16000;
export const RATE_OUT = 24000;
export const FRAME = 320;
export const FRAME_MS = 20;
/** A caller says one sentence at the start of each period and is silent for the rest of it. */
export const PERIOD_MS = 10_000;
export const PERIOD_FRAMES = PERIOD_MS / FRAME_MS;

const power = (pcm) => pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length;

/** The samples of a WAV file that Windows wrote, which has a header of 46 bytes. */
export function readWav(name, folder = 'agent/sound') {
  const bytes = fs.readFileSync(inWork(folder, name)).subarray(46);
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1)));
}

/** `pcm` without the frames of `size` at both ends that are not louder than `floor`. */
export function trimmed(pcm, size, floor) {
  const loud = (from) => power(pcm.subarray(from, from + size)) > floor * floor;
  let first = 0;
  while (!loud(first)) first += size;
  let last = Math.floor(pcm.length / size) * size;
  while (!loud(last - size)) last -= size;
  return pcm.subarray(first, last);
}

/** What a caller says in a WAV file, without the silence around it. */
export const spokenIn = (name, folder) => trimmed(readWav(name, folder), FRAME, 330);

/** `pcm` with the hiss of a quiet room. */
export function inRoom(pcm) {
  let noise = 1;
  return pcm.map((x) => {
    noise = (noise * 1103515245 + 12345) & 0x7fffffff;
    return x + ((noise >> 16) % 13) - 6;
  });
}

/** One period of a caller's microphone, and in how many frames the question is over. */
export function microphone() {
  const said = spokenIn('ask.wav');
  const pcm = new Int16Array(PERIOD_FRAMES * FRAME);
  pcm.set(said);
  return { pcm: inRoom(pcm), askFrames: said.length / FRAME };
}

/** Writes what `microphone` returns to files in `folder`, for the callers that are not JavaScript. */
export function writeMicrophone(folder, { pcm, askFrames }) {
  fs.writeFileSync(inWork(folder, 'mic.pcm'), pcm);
  fs.writeFileSync(inWork(folder, 'ask_frames.txt'), String(askFrames));
}

/** Follows one call: how long after each question the answer began, and how much of it came. */
export class Turns {
  asked = 0;
  answered = 0;
  lateMs = [];
  heardMs = 0;
  #endedAt = null;

  questionEnds(now) {
    this.asked++;
    this.#endedAt = now;
  }

  hears(now, pcm, rate) {
    const size = Math.max(1, Math.round(rate / 50));
    let voiced = 0;
    for (let i = 0; i < pcm.length; i += size) if (power(pcm.subarray(i, i + size)) > 200 * 200) voiced++;
    this.heardMs += voiced * FRAME_MS;
    if (voiced === 0 || this.#endedAt === null) return;
    this.answered++;
    this.lateMs.push(now - this.#endedAt);
    this.#endedAt = null;
  }
}
