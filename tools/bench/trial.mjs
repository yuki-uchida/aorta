// node trial.mjs CONTESTANT[=EXE] CALLS : starts a contestant, lets it wait, gives it calls and prints what it used as JSON.
// CALLS of "start" only measures how long it takes until it accepts connections.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { HERE, inWork, python, sleep } from './work.mjs';
import { AI_PORT, contestantOf } from './contestants.mjs';

const SETTLE_MS = 3000;
const IDLE_MS = 5000;
/** The last call has begun by then, and the measured part is a whole number of the callers' periods. */
const WARM_MS = 11_000;
const MEASURED_MS = 20_000;
const START_LIMIT_MS = 90_000;
const QUESTIONS_PER_CALL = 3;
/** With more, the last call would begin too late for its questions. */
const MOST_CALLS = 16;

/** Seconds for which all processors together were busy. */
export const busySeconds = () => os.cpus().reduce((sum, { times }) => sum + times.user + times.sys + times.irq, 0) / 1000;

const accepts = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

/** Runs a contestant under `meter.py`, and resolves when it takes calls. */
async function startMetered(contestant) {
  const { name, run, cwd = HERE, env, port, ready } = contestant;
  const log = inWork('logs', `${name}.log`);
  const meter = spawn(python('pipecat'), ['-I', 'meter.py', cwd, ...run], {
    cwd: HERE,
    env: { ...process.env, ...env, METER_LOG: log, PYTHONUNBUFFERED: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = readline.createInterface({ input: meter.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const look = () => { meter.stdin.write('look\n'); return next(); };
  const stop = async () => {
    meter.stdin.write('stop\n');
    const last = await next();
    await once(meter, 'exit');
    return last;
  };
  const { began } = await next();
  const isReady = ready ? async () => ready.test(fs.readFileSync(log, 'utf8')) : () => accepts(port);
  while (!(await isReady())) {
    if (Date.now() / 1000 - began > START_LIMIT_MS / 1000) {
      await stop();
      throw new Error(`${name} didn't start: ${fs.readFileSync(log, 'utf8').slice(-2000)}`);
    }
    await sleep(2);
  }
  return { startupMs: Date.now() - began * 1000, look, stop };
}

/** Runs a program of ours that prints "ready". */
async function helper([program, ...args], env) {
  const child = spawn(program, args, { cwd: HERE, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (part) => { out += part; });
  const exit = once(child, 'exit');
  while (!out.includes('ready')) {
    if (child.exitCode !== null) throw new Error(`${program} ${args.join(' ')} ended early`);
    await sleep(5);
  }
  return { child, result: async () => { await exit; return JSON.parse(out.trim().split('\n').at(-1)); } };
}

const cpuPercent = (a, b) => ((b.cycles_s - a.cycles_s) / (b.at - a.at)) * 100;

/** Starts to count what everything but the contestant uses, and returns how many processors that was on average. */
function watchOthers(ownBefore) {
  const [busyBefore, began] = [busySeconds(), Date.now()];
  return (ownAfter) => (busySeconds() - busyBefore - (ownAfter - ownBefore)) / ((Date.now() - began) / 1000);
}

/** The number of calls that a command line asks for, or "start". */
export function callsFrom(text) {
  if (text === 'start') return text;
  const calls = Number(text);
  if (!(calls >= 1 && calls <= MOST_CALLS)) throw new Error(`CALLS is "start" or 1 to ${MOST_CALLS}, not ${text}`);
  return calls;
}

async function idle(running) {
  await sleep(SETTLE_MS);
  const before = await running.look();
  await sleep(IDLE_MS);
  const after = await running.look();
  return { idle_mb: after.private_ws_mb, idle_cpu: cpuPercent(before, after), processes: after.processes };
}

async function talking(running, contestant, calls) {
  const seconds = (WARM_MS + MEASURED_MS) / 1000 + 1;
  const callers = await helper(contestant.callers(calls, seconds), contestant.callerEnv);
  await sleep(WARM_MS);
  const before = await running.look();
  const others = watchOthers(before.cpu_s);
  await sleep(MEASURED_MS);
  const after = await running.look();
  return {
    cpu_per_call: cpuPercent(before, after) / calls,
    busy_mb: after.private_ws_mb,
    other_cores: others(after.cpu_s),
    to_ask: calls * QUESTIONS_PER_CALL,
    ...(await callers.result()),
  };
}

export async function trial(label, calls) {
  const contestant = contestantOf(label);
  for (const folder of ['logs', 'flows']) fs.mkdirSync(inWork(folder), { recursive: true });
  contestant.prepare?.(calls === 'start' ? 1 : calls);
  const ai = await helper(['node', 'callers/fake_ai.mjs', String(AI_PORT)]);
  const server = contestant.server && spawn(contestant.server[0], contestant.server.slice(1), { stdio: 'ignore' });
  if (server) await sleep(1500);
  let running;
  try {
    const others = watchOthers(0);
    running = await startMetered(contestant);
    const row = { contestant: label, build: contestant.build, calls, startup_ms: running.startupMs, other_cores_at_start: others((await running.look()).cpu_s) };
    if (calls === 'start') return row;
    Object.assign(row, await idle(running), await talking(running, contestant, calls));
    const { peak_commit_mb } = await running.stop();
    running = null;
    return { ...row, peak_commit_mb };
  } finally {
    await running?.stop();
    server?.kill();
    ai.child.kill();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [label, calls] = process.argv.slice(2);
  console.log(JSON.stringify(await trial(label, callsFrom(calls)), null, 1));
  process.exit(0);
}
