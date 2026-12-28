// node suite.mjs FILE CALLS ROUNDS CONTESTANT[=EXE]... : trials in turn, each a line of JSON at the end of FILE.
// The order moves on by one each round, so that no contestant always runs after the same one. A trial waits until the computer is
// quiet, and one that other programs `disturbed` is done again. One that `failed` is the contestant's result and stays.
// Started again with the same FILE, it goes on where it was stopped.
import fs from 'node:fs';
import { sleep } from './work.mjs';
import { busySeconds, callsFrom, trial } from './trial.mjs';
import { buildOf } from './contestants.mjs';

const [file, callsText, roundsText, ...contestants] = process.argv.slice(2);
const calls = callsFrom(callsText);
const rounds = Number(roundsText);
/** In processors. LiveKit's callers and server take 2.3 themselves, and the others' callers less. */
const QUIET = Number(process.env.BENCH_QUIET ?? 1);
const DISTURBED = Number(process.env.BENCH_DISTURBED ?? 3.5);

async function untilQuiet() {
  let told = Date.now();
  for (let calm = 0; calm < 3;) {
    const before = busySeconds();
    await sleep(1500);
    const busy = (busySeconds() - before) / 1.5;
    calm = busy < QUIET ? calm + 1 : 0;
    if (Date.now() - told > 60_000) {
      console.log(`waiting: ${busy.toFixed(1)} processors are busy`);
      told = Date.now();
    }
  }
}

/** What went wrong. Questions that got no answer while others did aren't a failure: the table shows their number. */
function verdict(row) {
  const others = Math.max(row.other_cores_at_start ?? 0, row.other_cores ?? 0);
  if (others > DISTURBED) return { disturbed: `${others.toFixed(1)} processors were busy with something else` };
  if (row.error) return { failed: row.error };
  if (row.errors?.length) return { failed: row.errors.join('; ') };
  if (row.asked < row.to_ask) return { failed: `the calls began too late for ${row.to_ask - row.asked} of ${row.to_ask} questions` };
  if (row.answered === 0) return { failed: 'no question was answered' };
  return {};
}

async function undisturbed(round, contestant) {
  for (;;) {
    await untilQuiet();
    const result = await trial(contestant, calls).catch((e) => ({ contestant, calls, error: e.message }));
    const row = { round, ...result, ...verdict(result) };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    if (!row.disturbed) return row;
    console.log(round, contestant, 'disturbed:', row.disturbed);
  }
}

const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
for (const row of before) {
  if (row.calls !== calls || (row.build && row.build !== buildOf(row.contestant))) {
    throw new Error(`${file} holds trials with another number of calls or another build of ${row.contestant}`);
  }
}
const done = new Set(before.filter((row) => !row.disturbed).map((row) => `${row.round} ${row.contestant}`));

for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < contestants.length; i++) {
    const contestant = contestants[(i + round) % contestants.length];
    if (done.has(`${round} ${contestant}`)) continue;
    const row = await undisturbed(round, contestant);
    if (row.failed) {
      console.log(round, contestant, 'failed:', row.failed);
      continue;
    }
    const talked = calls === 'start' ? '' : `${row.cpu_per_call.toFixed(3)} % ${row.busy_mb.toFixed(1)} MB ${row.answered}/${row.asked}`;
    console.log(round, contestant, `${Math.round(row.startup_ms)} ms`, talked);
  }
}
process.exit(0);
