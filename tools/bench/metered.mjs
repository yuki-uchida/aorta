// What the benchmarks that drive a server with a load program share: the server runs under `meter.py`, the load
// program prints lines of JSON, and each trial becomes one line of a file.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { HERE, sleep } from './work.mjs';

const START_LIMIT_MS = 60_000;
const IDLE_MS = 1500;
/** With more processors busy for other programs than this, a trial is made again: it costs up to twice as much then. */
const MOST_OTHERS = os.cpus().length / 4;
/** A computer that is never quiet gets this many times the trials, and no more. */
const PATIENCE = 3;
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

/**
 * Gives each of `names` trials of `work`, in turn, until `file` has `count` from each that other programs didn't
 * disturb. Trials that are there already count, so a run that was stopped goes on where it was. The place in the turn
 * changes a lot from round to round, or the same few would meet every busy hour.
 */
export async function rounds(file, count, names, work, trial, summary) {
  const made = new Map(names.map((name) => [name, { all: 0, quiet: 0 }]));
  const note = (row) => {
    const one = made.get(row.echo ?? row.server);
    if (!one || row.work !== work) return;
    one.all++;
    if (!(row.other_cores > MOST_OTHERS)) one.quiet++;
  };
  if (fs.existsSync(file)) fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).forEach((line) => note(JSON.parse(line)));
  for (;;) {
    const wanting = names.filter((name) => made.get(name).quiet < count && made.get(name).all < count * PATIENCE);
    if (!wanting.length) return;
    const turn = Math.min(...wanting.map((name) => made.get(name).all));
    const first = Math.floor(((turn * GOLDEN) % 1) * wanting.length);
    for (let i = 0; i < wanting.length; i++) {
      const name = wanting[(first + i) % wanting.length];
      const round = made.get(name).all;
      const rows = [await trial(name)].flat().map((row) => ({ round, ...row }));
      fs.appendFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
      note(rows.at(-1));
      console.log(round, ...summary(rows.at(-1)));
    }
  }
}
