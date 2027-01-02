// node webrtc.mjs KIND URL CALLS SECONDS : calls over WebRTC that interrupt the reply, each a `caller` process of its own. The last
// line on stdout is JSON, see `score.mjs`.
import { spawn } from 'node:child_process';
import { openBridge } from '../callers/bridge.mjs';
import { inWork } from '../work.mjs';
import { SOUND } from './microphone.mjs';

const [kind, url, calls, seconds] = process.argv.slice(2);
const errors = [];
const bridge = await openBridge(kind, url, errors);
console.log('ready');

async function call() {
  const caller = spawn(inWork('agent/bin/load.exe'), [bridge.port, '/', seconds, inWork(SOUND, 'mic.opus_packets'), 'interrupt'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  caller.stdout.on('data', (part) => { out += part; });
  await new Promise((resolve) => caller.on('close', resolve));
  const { error, ...trace } = JSON.parse(out);
  if (error) errors.push(error);
  return { ...trace, rate: 16000, live: true };
}
const traces = await Promise.all(Array.from({ length: Number(calls) }, call));
bridge.hangUp();
process.stdout.write(`${JSON.stringify({ calls: traces, errors })}\n`, () => process.exit(0));
