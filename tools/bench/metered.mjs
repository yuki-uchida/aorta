// What the benchmarks that drive a server with a load program share: the server runs under `meter.py`, the load
// program prints lines of JSON, and each trial becomes one line of a file.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { busySeconds } from './trial.mjs';
import { checkSession, gapIn, HERE, nameOf, readTrials, sleep } from './work.mjs';

const START_LIMIT_MS = 60_000;
const IDLE_MS = 1500;
/** With more processors busy for other programs than this, a trial is made again: it costs up to twice as much then. */
const MOST_OTHERS = os.cpus().length / 4;
/** A computer that is never quiet gets this many times the trials, and no more. */
const PATIENCE = 3;
/** How many more milliseconds this process waits for other programs to come to rest. */
let patience = Number(process.env.BENCH_PATIENCE_S ?? 1800) * 1000;
const GLANCE_MS = 250;
/** Steps of this part of a circle never come close to an earlier one. */
const GOLDEN = 0.618;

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

/** The first digits of a hash of what is in `files`. */
export const hashOf = (...files) => files.reduce((hash, file) => hash.update(fs.readFileSync(file)), createHash('sha256')).digest('hex').slice(0, 12);
/** Tells apart what gives the work and measures it: the `files` of the load, and the meter. */
export const measuredBy = (...files) => hashOf(...files, path.join(HERE, 'meter.py'));

/** How many processors were busy between two looks with neither the contestant nor what gave it work. */
export const otherCores = (before, after) => {
  const [busy, own, load] = ['busy_s', 'cpu_s', 'load_cpu_s'].map((key) => after[key] - before[key]);
  return (busy - own - load) / (after.at - before.at);
};

/**
 * Runs `run` under `meter.py`, waits until `ready` says so, lets it rest, and adds to `row` what `measure(look)`
 * found, `startup_ms`, `idle_mb` and `peak_commit_mb`. A trial that went wrong gets `failed`. `look` takes the talkers
 * that give the work.
 */
export async function metered(row, { run, env, log, ready, measure }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const meter = talker(process.env.BENCH_PYTHON ?? 'python', ['-I', 'meter.py', HERE, ...run], { env: { ...env, METER_LOG: log } });
  const look = async (...loads) => {
    meter.child.stdin.write(`look ${loads.map(({ child }) => child.pid).join(' ')}\n`);
    return { ...await meter.next(), busy_s: busySeconds() };
  };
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

/** Waits until few other processors are busy, for `limit` ms at most, and says how long that took. */
async function forQuiet(limit) {
  if (limit <= 0) return 0;
  const began = Date.now();
  for (;;) {
    const [busy, at] = [busySeconds(), Date.now()];
    await sleep(Math.min(GLANCE_MS, limit));
    const waited = Date.now() - began;
    if ((busySeconds() - busy) / ((Date.now() - at) / 1000) <= MOST_OTHERS || waited >= limit) return waited;
  }
}

/** Drops the line that a run was writing when it was stopped. Its trial is made again. */
function mend(file) {
  if (!fs.existsSync(file)) return;
  const bytes = fs.readFileSync(file);
  const end = bytes.lastIndexOf('\n') + 1;
  if (end < bytes.length) fs.truncateSync(file, end);
}

/**
 * Gives the contestants `names` trials in turn, until `file` has `count` from each that did their work while other
 * programs left it alone. `begin(name)` is the row that one begins with: who it is, which build, what work,
 * `measured_by`, and `wanted` if that isn't `count`. `trial` adds the rest. Trials that are there already count, so a
 * run that was stopped goes on where it was, but not with another program or other work. The place in the turn changes
 * a lot from round to round, or the same few would meet every busy hour.
 */
export async function rounds(file, count, names, begin, trial, summary) {
  mend(file);
  const rows = readTrials(file);
  const begun = names.map(begin);
  checkSession([...rows, ...begun]);
  const of = (one) => rows.filter((row) => row.work === one.work && nameOf(row) === nameOf(one));
  const quiet = (one) => of(one).filter((row) => !row.failed && row.other_cores <= MOST_OTHERS);
  for (;;) {
    const wanting = begun.filter((one) => quiet(one).length < count && of(one).length < count * PATIENCE);
    if (!wanting.length) return;
    const turn = Math.min(...wanting.map((one) => of(one).length));
    const first = Math.floor(((turn * GOLDEN) % 1) * wanting.length);
    for (let i = 0; i < wanting.length; i++) {
      const one = wanting[(first + i) % wanting.length];
      patience -= await forQuiet(patience);
      // Someone may have built it again since the run began.
      checkSession([one, begin(nameOf(one))]);
      const row = await trial({ round: of(one).length, wanted: count, ...one });
      row.failed ??= gapIn({ ...row, other_cores: row.other_cores ?? null });
      rows.push(row);
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
      console.log(row.round, ...summary(row));
    }
  }
}
