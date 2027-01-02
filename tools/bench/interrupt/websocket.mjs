// node websocket.mjs KIND URL CALLS SECONDS : calls over WebSocket that interrupt the reply. The last line on stdout is JSON, see
// `score.mjs`.
import { fileURLToPath } from 'node:url';
import { rms } from '../../e2e/audio.mjs';
import { socketOf } from '../callers/sockets.mjs';
import { FRAME, FRAME_MS } from '../callers/speech.mjs';
import { microphoneOf, utterances } from './microphone.mjs';
import { INTERRUPT_AFTER_MS, QUIET_FRAMES, REST_MS } from './protocol.mjs';

const TICK_MS = 4;
/** The level above which samples of 16 bits are a voice. */
const LOUD = 330;
const nowUs = () => Math.round(performance.now() * 1000);

/** One call that says what `mic` has. It resolves to what was heard, and when. */
function call(how, i, mic, seconds, errors) {
  const last = mic.pcm.length / FRAME - 1;
  const trace = { rate: how.rate, live: false, events: [] };
  const begin = performance.now();
  let end = begin + seconds * 1000;
  let [at, sent, first, heardAt] = [0, 0, Infinity, null];

  function send(now) {
    ws.send(how.pack(mic.pcm.subarray(at * FRAME, (at + 1) * FRAME)));
    sent++;
    if (at === mic.askFrames) trace.trigger_us = nowUs();
    if (at === last - QUIET_FRAMES) {
      trace.said_us = nowUs();
      end = Math.min(end, now + REST_MS);
    }
    const waits = at === mic.askFrames - 1 && !(heardAt !== null && now >= heardAt + INTERRUPT_AFTER_MS);
    if (!waits && at < last) at++;
  }

  const ws = new WebSocket(how.url(i));
  ws.binaryType = 'arraybuffer';
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const now = performance.now();
      while (now >= first + sent * FRAME_MS) send(now);
      if (now >= end) finish();
    }, TICK_MS);
    const finish = () => {
      clearInterval(timer);
      ws.onclose = null;
      ws.close();
      trace.over_us = nowUs();
      resolve(trace);
    };
    ws.onopen = () => {
      how.start(ws);
      first = performance.now();
    };
    ws.onmessage = ({ data }) => {
      const at_us = nowUs();
      if (how.isFlush(data)) trace.events.push({ at_us });
      const pcm = how.unpack(data);
      if (!pcm?.length) return;
      if (rms(pcm) > LOUD) heardAt ??= performance.now();
      trace.events.push({ at_us, pcm: Buffer.from(pcm.buffer).toString('base64') });
    };
    ws.onclose = (e) => { errors.push(`call ${i} closed: ${e.code} ${e.reason}`); finish(); };
  });
}

export async function callAll(kind, url, calls, seconds, mic) {
  const errors = [];
  const how = socketOf(kind, url, errors);
  const traces = await Promise.all(Array.from({ length: calls }, (_, i) => call(how, i, mic, seconds, errors)));
  return { calls: traces, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [kind, url, calls, seconds] = process.argv.slice(2);
  console.log('ready');
  const found = await callAll(kind, url, Number(calls), Number(seconds), microphoneOf(...utterances()));
  // A contestant that doesn't hang up would keep this program alive.
  process.stdout.write(`${JSON.stringify(found)}\n`, () => process.exit(0));
}
