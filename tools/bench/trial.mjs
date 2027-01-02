// One trial of one contestant: starts it, lets it wait, gives it calls and measures what it uses. See agents/bench.mjs.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import readline from 'node:readline';
import { HERE, inWork, sleep } from './work.mjs';

const SETTLE_MS = 3000;
const IDLE_MS = 5000;
/** The last call has begun by then, and the measured part is a whole number of the callers' periods. */
const WARM_MS = 11_000;
const MEASURED_MS = 20_000;
const START_LIMIT_MS = 90_000;
export const QUESTIONS_PER_CALL = 3;

/** Seconds for which all processors together were busy. */
export const busySeconds = () => os.cpus().reduce((sum, { times }) => sum + times.user + times.sys + times.irq, 0) / 1000;

export const accepts = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

/** Runs a contestant under `meter.py`, and resolves when it takes calls. */
async function startMetered({ label, run, cwd, env, port, ready, log }) {
  const meter = spawn(process.env.BENCH_PYTHON ?? 'python', ['-I', 'meter.py', cwd, ...run], {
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
      throw new Error(`${label} didn't start: ${fs.readFileSync(log, 'utf8').slice(-2000)}`);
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

async function idle(running) {
  await sleep(SETTLE_MS);
  const before = await running.look();
  await sleep(IDLE_MS);
  const after = await running.look();
  return { idle_mb: after.private_ws_mb, idle_cpu: cpuPercent(before, after) };
}

async function talking(running, contestant, calls) {
  const seconds = (WARM_MS + MEASURED_MS) / 1000 + 1;
  const callers = await helper(contestant.callers(calls, seconds), contestant.callerEnv);
  await sleep(WARM_MS);
  const before = await running.look();
  const [busyBefore, began] = [busySeconds(), Date.now()];
  await sleep(MEASURED_MS);
  const after = await running.look();
  const others = (busySeconds() - busyBefore - (after.cpu_s - before.cpu_s)) / ((Date.now() - began) / 1000);
  const { asked, answered, heard_ms, late_ms, errors } = await callers.result();
  return { cpu_per_call: cpuPercent(before, after) / calls, busy_mb: after.private_ws_mb, other_cores: others, asked, answered, heard_ms, late_ms, errors };
}

/** `contestant` says how to start one and how to call it, and `ai` is the command of the AI services that it uses. */
export async function trial(contestant, calls, ai) {
  contestant.prepare?.(calls);
  const services = await helper(ai);
  const server = contestant.server && spawn(contestant.server[0], contestant.server.slice(1), { stdio: 'ignore' });
  if (server) await sleep(1500);
  let running;
  try {
    running = await startMetered(contestant);
    const row = { startup_ms: running.startupMs, ...(await idle(running)), ...(await talking(running, contestant, calls)) };
    const { peak_commit_mb } = await running.stop();
    running = null;
    if (services.child.exitCode !== null) throw new Error('the AI services ended early');
    return { ...row, peak_commit_mb };
  } finally {
    await running?.stop();
    server?.kill();
    services.child.kill();
  }
}

/**
 * Shorter trial for interruption responsiveness: skips the idle settle phase, runs the reactive
 * callers to completion (or deadline), records `other_cores` for quiet-machine selection, and
 * reads genuine STT/LLM/TTS audit counts from `aiStatsUrl`.
 */
export async function interruptTrial(contestant, calls, ai, aiStatsUrl) {
  contestant.prepare?.(calls);
  const services = await helper(ai);
  const server = contestant.server && spawn(contestant.server[0], contestant.server.slice(1), { stdio: 'ignore' });
  if (server) await sleep(1500);
  let running;
  try {
    running = await startMetered(contestant);
    const startupMs = running.startupMs;
    const before = await running.look();
    const [busyBefore, began] = [busySeconds(), Date.now()];
    const callers = await helper(contestant.callers(calls), contestant.callerEnv);
    const callerResult = await callers.result();
    const after = await running.look();
    const elapsed = Math.max(0.05, (Date.now() - began) / 1000);
    const others = (busySeconds() - busyBefore - (after.cpu_s - before.cpu_s)) / elapsed;
    const aiStats = aiStatsUrl ? await fetch(aiStatsUrl).then((res) => res.json()) : null;
    const { peak_commit_mb } = await running.stop();
    running = null;
    if (services.child.exitCode !== null) throw new Error('the AI services ended early');
    return {
      startup_ms: startupMs,
      other_cores: others,
      busy_mb: after.private_ws_mb,
      peak_commit_mb,
      callerResult,
      aiStats,
    };
  } finally {
    await running?.stop();
    server?.kill();
    services.child.kill();
  }
}
