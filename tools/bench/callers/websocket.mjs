// node websocket.mjs KIND URL CALLS SECONDS : calls that talk over WebSocket. The last line on stdout is JSON.
import { median } from '../work.mjs';
import { socketOf } from './sockets.mjs';
import { FRAME, FRAME_MS, PERIOD_FRAMES, PERIOD_MS, Turns, microphone } from './speech.mjs';

const [kind, url] = process.argv.slice(2);
const [calls, seconds] = process.argv.slice(4).map(Number);
const errors = [];
const how = socketOf(kind, url, errors);
const mic = microphone();
const begin = performance.now() + 300;
let over = false;

const open = Array.from({ length: calls }, (_, i) => {
  const call = { turns: new Turns(), sent: 0, begin: begin + (i * PERIOD_MS) / calls, ws: null, ready: false };
  setTimeout(() => {
    call.ws = new WebSocket(how.url(i));
    call.ws.binaryType = 'arraybuffer';
    call.ws.onopen = () => { how.start(call.ws); call.ready = true; };
    call.ws.onclose = (e) => { call.ready = false; if (!over) errors.push(`call ${i} closed: ${e.code} ${e.reason}`); };
    call.ws.onmessage = (e) => { const pcm = how.unpack(e.data); if (pcm) call.turns.hears(performance.now(), pcm, how.rate); };
  }, call.begin - 250 - performance.now());
  return call;
});

const timer = setInterval(() => {
  const now = performance.now();
  for (const call of open) {
    while (call.ready && now >= call.begin + call.sent * FRAME_MS) {
      const at = call.sent++ % PERIOD_FRAMES;
      call.ws.send(how.pack(mic.pcm.subarray(at * FRAME, (at + 1) * FRAME)));
      if (at === mic.askFrames - 1) call.turns.questionEnds(now);
    }
  }
}, 4);
console.log('ready');

setTimeout(() => {
  over = true;
  clearInterval(timer);
  for (const call of open) call.ws?.close();
  const turns = open.map((call) => call.turns);
  const sum = (key) => turns.reduce((total, t) => total + t[key], 0);
  const lateMs = turns.flatMap((t) => t.lateMs);
  console.log(JSON.stringify({ asked: sum('asked'), answered: sum('answered'), heard_ms: sum('heardMs'), late_ms: median(lateMs), worst_ms: Math.max(0, ...lateMs), errors }));
  setTimeout(() => process.exit(0), 200);
}, seconds * 1000);
