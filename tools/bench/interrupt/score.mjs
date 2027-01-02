// Says how long an interrupted reply went on, from what a caller wrote down:
//   {rate, live, events: [{at_us, pcm}], trigger_us, said_us, over_us, lost}
// `pcm` is 16-bit sound in base64, and an event without it told the page to drop the sound that it stored. With `live`, each
// packet counts as heard when it arrives, and without it a page stores some first. The caller began utterance B at `trigger_us`,
// sent its last frame at `said_us` and hung up at `over_us`. `lost` is how many packets didn't arrive, for a caller that knows.
import { decodePcm16, goertzelPower } from '../../e2e/audio.mjs';
import { median } from '../work.mjs';
import { REPLY_A, REPLY_B, TONES } from './protocol.mjs';

/** What the page of Parrot stores before it begins to play. */
const STORED_MS = 60;
const STEP_MS = 10;
/** A tone of the fake speech service has about 0.06. */
const LEAST_POWER = 0.008;
const LEAST_B_MS = 800;
/** How much of the time between the beginning of reply A and the interruption it has to be heard. Live packets that come together leave a gap. */
const LEAST_A = 0.5;

/** The sound that leaves the speaker, from the first event on. */
function played({ rate, live, events, over_us }) {
  const at = (us) => Math.round(((us - events[0].at_us) * rate) / 1e6);
  const out = new Float32Array(at(over_us));
  let end = -1;
  let stored = [];
  const play = (pcm) => {
    if (end < out.length) out.set(pcm.subarray(0, out.length - end), end);
    end += pcm.length;
  };
  for (const { at_us, pcm } of events) {
    const now = at(at_us);
    if (!pcm) {
      out.fill(0, now);
      end = -1;
      stored = [];
      continue;
    }
    const sound = decodePcm16(Buffer.from(pcm, 'base64'));
    if (live) {
      // Added, so that no packet hides the one that came just before it.
      for (let i = 0; i < sound.length && now + i < out.length; i++) out[now + i] += sound[i];
      continue;
    }
    if (end >= now) {
      play(sound);
      continue;
    }
    stored.push(sound);
    if (stored.reduce((sum, part) => sum + part.length, 0) < (STORED_MS * rate) / 1000) continue;
    end = now;
    stored.forEach(play);
    stored = [];
  }
  return out;
}

/** The times in microseconds at which steps with the tone of each reply end. */
function heard(trace) {
  const size = (trace.rate * STEP_MS) / 1000;
  const sound = played(trace);
  const [a, b] = [[], []];
  for (let i = 0; i + size <= sound.length; i += size) {
    const step = sound.subarray(i, i + size);
    const [powerA, powerB] = [REPLY_A, REPLY_B].map((text) => goertzelPower(step, TONES[text].hz, trace.rate));
    if (Math.max(powerA, powerB) < LEAST_POWER) continue;
    (powerA > powerB ? a : b).push(trace.events[0].at_us + ((i + size) * 1e6) / trace.rate);
  }
  return { a, b };
}

/** The times of one call in milliseconds, or why it doesn't count. */
export function score(trace) {
  const { trigger_us, said_us, events, lost } = trace;
  if (lost) return { failed: `${lost} packets were lost` };
  if (trigger_us === undefined) return { failed: 'the first question got no answer' };
  if (said_us === undefined) return { failed: 'the call ended before the interruption was over' };
  const { a, b } = heard(trace);
  const stepUs = STEP_MS * 1000;
  const before = a.filter((us) => us <= trigger_us).length * stepUs;
  if (!(before >= LEAST_A * (trigger_us - a[0]) && a.at(-1) > trigger_us)) return { failed: 'the reply was not being heard when the caller interrupted it' };
  if (a.at(-1) >= said_us) return { failed: 'the interrupted reply was still heard after the caller had finished' };
  const after = b.filter((us) => us > said_us);
  if (after.length * STEP_MS < LEAST_B_MS) return { failed: `only ${after.length * STEP_MS} ms of the answer to the interruption` };
  const flush = events.find(({ at_us, pcm }) => !pcm && at_us >= trigger_us);
  const since = (us, from) => (us - from) / 1000;
  return {
    stop_ms: since(a.at(-1), trigger_us),
    ...(flush && { flush_ms: since(flush.at_us, trigger_us) }),
    reanswer_ms: since(after[0] - stepUs, said_us),
  };
}

/** The numbers of a trial: the medians of its calls, or `failed`. */
export function verdict({ calls, errors }) {
  const scores = calls.map(score);
  const failed = [...errors, ...scores.flatMap((one, i) => (one.failed ? [`call ${i}: ${one.failed}`] : []))].join('; ');
  if (failed) return { failed };
  const middle = (key) => median(scores.map((one) => one[key]).filter((ms) => ms !== undefined)) ?? undefined;
  return { stop_ms: middle('stop_ms'), flush_ms: middle('flush_ms'), reanswer_ms: middle('reanswer_ms') };
}
