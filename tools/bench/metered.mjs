// What the benchmarks that drive a server with a load program share: the server runs under `meter.py`, the load
// program prints lines of JSON, and each trial becomes one line of a file.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { HERE, sleep } from './work.mjs';

const START_LIMIT_MS = 60_000;
const IDLE_MS = 1500;

/** A program that prints lines of JSON, and `next` for the next one. */
export function talker(program, args, { cwd = HERE, env } = {}) {
  const child = spawn(program, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error(`${path.basename(program)} ended early`);
    return JSON.parse(line.value);
  };
  return { child, next, ended: once(child, 'exit') };
}

/** The first line about `event`, with `came`, when that was. What went wrong before it goes to `troubles`. */
export async function wait(load, event, troubles) {
  for (;;) {
    const line = await load.next();
    if (line.event === event) return { ...line, came: Date.now() };
    troubles.push(`${line.event}${line.why ? `: ${line.why}` : ''}`);
  }
}

/** The meter is read a moment after the load programs say so. More than this part of the time apart spoils a trial. */
const MOST_SKEW = 0.05;

/**
 * Why the meter didn't look at the same time as the load programs worked, if it didn't: it took `time` seconds for
 * `seconds` of work, or the programs whose first lines are `began` didn't begin together.
 */
export function skewed(time, seconds, began) {
  const apart = (Math.max(...began.map((line) => line.came)) - Math.min(...began.map((line) => line.came))) / 1000;
  if (apart > MOST_SKEW * seconds) return `the load programs began ${apart.toFixed(2)} s apart`;
  if (Math.abs(time / seconds - 1) > MOST_SKEW) return `the meter was read for ${((time / seconds - 1) * 100).toFixed(0)} % more time than the work took`;
  return undefined;
}

/**
 * Runs `run` under `meter.py`, waits until `ready` says so, lets it rest, and adds to `row` what `measure(look)`
 * found, `startup_ms`, `idle_mb` and `peak_commit_mb`. A trial that went wrong gets `failed`.
 */
export async function metered(row, { run, env, log, ready, measure }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const meter = talker(process.env.BENCH_PYTHON ?? 'python', ['-I', 'meter.py', HERE, ...run], { env: { ...env, METER_LOG: log } });
  const look = () => { meter.child.stdin.write('look\n'); return meter.next(); };
  try {
    const { began } = await meter.next();
    while (!(await ready())) {
      if (Date.now() - began * 1000 > START_LIMIT_MS) throw new Error('it never answered');
      await sleep(2);
    }
    row.startup_ms = Date.now() - began * 1000;
    await sleep(IDLE_MS);
    row.idle_mb = (await look()).private_ws_mb;
    Object.assign(row, await measure(look));
  } catch (error) {
    row.failed = error.message;
  }
  meter.child.stdin.write('stop\n');
  row.peak_commit_mb = (await meter.next().catch(() => ({}))).peak_commit_mb;
  await meter.ended;
  return row;
}

/** Waits until `isFree` says that a port can be used. On a busy computer the last contestant takes a while to go. */
export async function untilFree(port, isFree) {
  for (const began = Date.now(); !(await isFree()); await sleep(100)) {
    if (Date.now() - began > START_LIMIT_MS) throw new Error(`port ${port} is taken`);
  }
}

/** Gives each of `names` a trial in every round, the order moving on by one each time, and adds each row to `file`. */
export async function rounds(file, count, names, trial, summary) {
  for (let round = 0; round < count; round++) {
    for (let i = 0; i < names.length; i++) {
      const row = { round, ...(await trial(names[(i + round) % names.length])) };
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
      console.log(round, ...summary(row));
    }
  }
}
