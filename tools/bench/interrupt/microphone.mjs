// What the caller says: a second of silence, utterance A, utterance B, and QUIET_FRAMES after each. A caller sends the frame
// before B again and again until it is time to interrupt, and the last one until the call ends.
import fs from 'node:fs';
import { inWork } from '../work.mjs';
import { FRAME, FRAME_MS, RATE, inRoom, spokenIn } from '../callers/speech.mjs';
import { QUIET_FRAMES } from './protocol.mjs';

export const SOUND = 'agent/interrupt';
const LEAD_FRAMES = 1000 / FRAME_MS;

/** `askFrames` is how many frames there are before B. `a` and `b` are what was said, without the silence around it. */
export function microphoneOf(a, b) {
  const askFrames = LEAD_FRAMES + a.length / FRAME + QUIET_FRAMES;
  const pcm = new Int16Array((askFrames + QUIET_FRAMES) * FRAME + b.length);
  pcm.set(a, RATE);
  pcm.set(b, askFrames * FRAME);
  return { pcm: inRoom(pcm), askFrames };
}

export const utterances = () => [spokenIn('ask.wav'), spokenIn('barge.wav', SOUND)];

/** Writes it to files, for the callers that are not JavaScript. */
export function writeMicrophone() {
  const { pcm, askFrames } = microphoneOf(...utterances());
  fs.writeFileSync(inWork(SOUND, 'mic.pcm'), pcm);
  fs.writeFileSync(inWork(SOUND, 'ask_frames.txt'), String(askFrames));
}
