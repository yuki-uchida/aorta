// node webrtc.mjs KIND URL CALLS SECONDS : calls over WebRTC, each a `caller` process of its own. The last line on stdout is JSON.
import { median, sleep } from '../work.mjs';
import { PERIOD_MS } from './speech.mjs';
import { callOnce, openBridge } from './bridge.mjs';

const [kind, url] = process.argv.slice(2);
const [calls, seconds] = process.argv.slice(4).map(Number);
const errors = [];
const bridge = await openBridge(kind, url, errors);
const end = performance.now() + seconds * 1000;
console.log('ready');

async function call(i) {
  await sleep((i * PERIOD_MS) / calls);
  const left = Math.round((end - performance.now()) / 1000);
  const result = await callOnce(bridge.port, left, 'agent/sound/mic.opus_packets');
  if (result.error) errors.push(`call ${i}: ${result.error}`);
  return result;
}
const results = await Promise.all(Array.from({ length: calls }, (_, i) => call(i)));
bridge.hangUp();
const sum = (key) => results.reduce((total, r) => total + r[key], 0);
const lateMs = results.flatMap((r) => r.late_us.map((us) => us / 1000));
console.log(JSON.stringify({ asked: sum('asked'), answered: lateMs.length, heard_ms: sum('heard_ms'), late_ms: median(lateMs), worst_ms: Math.max(0, ...lateMs), lost: sum('lost'), errors }));
process.exit(0);
