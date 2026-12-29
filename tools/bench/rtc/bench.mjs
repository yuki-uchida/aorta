// node bench.mjs FILE WORK CALLS SECONDS ROUNDS ECHO... : gives each echo the same work in turn, and adds a line of JSON per trial to FILE.
// WORK is audio, data, bulk or connect, see load/main.blood. An ECHO is a name in `echoes.mjs` or a path to an .exe.
// The order moves on by one each round. A trial that went wrong is written down as `failed` and not repeated.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { busySeconds } from '../trial.mjs';
import { HERE, inWork, sleep } from '../work.mjs';
import { commandOf, buildOf } from './echoes.mjs';

const PORT = Number(process.env.BENCH_PORT ?? 45900);
const START_LIMIT_MS = 60_000;
const IDLE_MS = 1500;
/** Longer than any honest run. A client that is still there then waits for something that never comes. */
const LIMIT_MS = 120_000;
const LARGE = 16_384;

const accepts = () => new Promise((resolve) => {
  const socket = net.connect(PORT, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

/** A program that prints lines of JSON, and `next` for the next one. */
function talker(program, args, env) {
  const child = spawn(program, args, { cwd: HERE, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error(`${path.basename(program)} ended early`);
    return JSON.parse(line.value);
  };
  return { child, next, ended: once(child, 'exit') };
}

/** The first line about `event`. What went wrong before it goes to `troubles`. */
async function wait(load, event, troubles) {
  for (;;) {
    const line = await load.next();
    if (line.event === event) return line;
    troubles.push(`${line.event}${line.why ? `: ${line.why}` : ''}`);
  }
}

async function measure(look, work, calls, seconds) {
  const troubles = [];
  const load = talker(inWork('rtc/bin/load.exe'), [String(PORT), String(calls), String(seconds), work]);
  const limit = setTimeout(() => load.child.kill(), LIMIT_MS + seconds * 1000);
  try {
    const began = await wait(load, 'begin', troubles);
    const [before, busy] = [await look(), busySeconds()];
    const ended = await wait(load, 'end', troubles);
    const after = await look();
    const over = work === 'connect' ? ended : await wait(load, 'over', troubles);
    const [time, spent] = [after.at - before.at, after.cycles_s - before.cycles_s];
    const back = ended.back - began.back;
    const cost = {
      audio: { cpu_per_call: (spent / time / calls) * 100, us_per_packet: (spent / back) * 1e6 },
      data: { cpu_per_call: (spent / time / calls) * 100, us_per_packet: (spent / back) * 1e6 },
      bulk: { ms_per_mb: (spent / (back * LARGE)) * 1e9, mb_per_s: (back * LARGE) / 1e6 / time },
      connect: { ms_per_connection: (spent / (ended.calls - ended.failed)) * 1e3, connections: ended.calls - ended.failed },
    }[work];
    const row = {
      ...cost, busy_mb: after.private_ws_mb, median_us: ended.median_us, p99_us: ended.p99_us,
      sent: over.sent, back: over.back, wrong: over.wrong, other_cores: (busySeconds() - busy - (after.cpu_s - before.cpu_s)) / time,
    };
    const lost = work === 'bulk' ? 0 : over.sent - over.back;
    if (troubles.length) row.failed = `${troubles.length} times: ${troubles[0]}`;
    else if (over.wrong) row.failed = `${over.wrong} wrong messages`;
    else if (lost > over.sent / 1000) row.failed = `${lost} of ${over.sent} never came back`;
    else if (work !== 'connect' && !back) row.failed = 'nothing came back';
    return row;
  } finally {
    clearTimeout(limit);
    load.child.kill();
    await load.ended;
  }
}

export async function trial(echo, work, calls, seconds) {
  if (await accepts()) throw new Error(`port ${PORT} is taken`);
  const { run, env } = commandOf(echo, PORT);
  fs.mkdirSync(inWork('logs'), { recursive: true });
  const log = inWork('logs', `rtc_${path.basename(echo)}.log`);
  const meter = talker(process.env.BENCH_PYTHON ?? 'python', ['-I', 'meter.py', HERE, ...run], { ...env, METER_LOG: log });
  const look = () => { meter.child.stdin.write('look\n'); return meter.next(); };
  const row = { echo, build: buildOf(echo), work, calls, seconds };
  try {
    const { began } = await meter.next();
    while (!(await accepts())) {
      if (Date.now() - began * 1000 > START_LIMIT_MS) throw new Error('it never accepted a connection');
      await sleep(2);
    }
    row.startup_ms = Date.now() - began * 1000;
    await sleep(IDLE_MS);
    row.idle_mb = (await look()).private_ws_mb;
    Object.assign(row, await measure(look, work, calls, seconds));
  } catch (error) {
    row.failed = error.message;
  }
  meter.child.stdin.write('stop\n');
  row.peak_commit_mb = (await meter.next().catch(() => ({}))).peak_commit_mb;
  await meter.ended;
  return row;
}

const [file, work, ...rest] = process.argv.slice(2);
const [calls, seconds, rounds] = rest.map(Number);
const echoes = rest.slice(3);
const KEYS = { audio: 'us_per_packet', data: 'us_per_packet', bulk: 'ms_per_mb', connect: 'ms_per_connection' };
for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < echoes.length; i++) {
    const row = { round, ...(await trial(echoes[(i + round) % echoes.length], work, calls, seconds)) };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    console.log(round, path.basename(row.echo), row.failed ?? `${row[KEYS[work]].toFixed(3)} ${KEYS[work]}, ${row.busy_mb.toFixed(2)} MB, others ${row.other_cores.toFixed(1)}`);
  }
}
process.exit(0);
