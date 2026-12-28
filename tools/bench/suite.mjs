// node suite.mjs FILE CALLS ROUNDS CONTESTANT[=EXE]... : trials in turn, each a line of JSON at the end of FILE.
// The order moves on by one each round, so that no contestant always runs after the same one. A trial waits until the computer is
// quiet. One that other programs disturbed, or whose callers failed, doesn't count and is done again. The file says why in `rejected`.
// Started again with the same FILE, it goes on where it was stopped.
import fs from 'node:fs';
import { sleep } from './work.mjs';
import { busySeconds, trial } from './trial.mjs';

const [file, callsText, roundsText, ...contestants] = process.argv.slice(2);
const calls = callsText === 'start' ? callsText : Number(callsText);
const rounds = Number(roundsText);
/** In processors. LiveKit's callers and server take 2.3 themselves, and the others' callers less. */
const QUIET = Number(process.env.BENCH_QUIET ?? 1);
const DISTURBED = Number(process.env.BENCH_DISTURBED ?? 3.5);

async function untilQuiet() {
  for (let calm = 0; calm < 3;) {
    const before = busySeconds();
    await sleep(1500);
    calm = (busySeconds() - before) / 1.5 < QUIET ? calm + 1 : 0;
  }
}

/** Why a trial doesn't count. A question without an answer is the contestant's result and no reason. */
function fault(row) {
  const others = Math.max(row.other_cores_at_start, row.other_cores ?? 0);
  if (others > DISTURBED) return `${others.toFixed(1)} processors were busy with something else`;
  if (row.errors?.length) return row.errors.join('; ');
  if (row.asked < row.to_ask) return `the callers asked ${row.asked} of ${row.to_ask} questions`;
  return null;
}

async function goodTrial(round, contestant) {
  for (;;) {
    await untilQuiet();
    const row = { round, ...(await trial(contestant, calls)) };
    const rejected = fault(row);
    fs.appendFileSync(file, `${JSON.stringify(rejected ? { ...row, rejected } : row)}\n`);
    if (!rejected) return row;
    console.log(round, contestant, 'rejected:', rejected);
  }
}

const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const done = new Set(before.filter((row) => !row.rejected).map((row) => `${row.round} ${row.contestant}`));

for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < contestants.length; i++) {
    const contestant = contestants[(i + round) % contestants.length];
    if (done.has(`${round} ${contestant}`)) continue;
    const row = await goodTrial(round, contestant);
    const talked = calls === 'start' ? '' : `${row.cpu_per_call.toFixed(3)} % ${row.busy_mb.toFixed(1)} MB ${row.answered}/${row.asked}`;
    console.log(round, row.contestant, `${Math.round(row.startup_ms)} ms`, talked);
  }
}
process.exit(0);
