// node webrtc.mjs KIND URL CALLS SECONDS : calls over WebRTC that interrupt the reply, each a `caller` process of its own. The last
// line on stdout is JSON, see `score.mjs`.
import { callOnce, openBridge } from '../callers/bridge.mjs';
import { SOUND } from './microphone.mjs';

const [kind, url, calls, seconds] = process.argv.slice(2);
const errors = [];
const bridge = await openBridge(kind, url, errors);
console.log('ready');

async function call() {
  const { error, ...trace } = await callOnce(bridge.port, seconds, `${SOUND}/mic.opus_packets`, 'interrupt');
  if (!trace.events) throw new Error('load.exe is older than this benchmark, build it again');
  if (error) errors.push(error);
  return { ...trace, rate: 16000, live: true };
}
const traces = await Promise.all(Array.from({ length: Number(calls) }, call));
bridge.hangUp();
process.stdout.write(`${JSON.stringify({ calls: traces, errors })}\n`, () => process.exit(0));
