// node bench.mjs FILE WORK ROUNDS [NAME...] : adds a line of JSON to FILE for each trial of the codec benchmark.
// WORK is a name in `contestants.mjs` or `all`; without NAMEs all contestants of a work take part, in turns, the
// order moving on by one each round. A trial is one process. It times its own rounds of 20 ms pieces; `memory`
// holds 200 encoder and decoder pairs and looks at the memory from outside. `quality.jsonl` next to FILE, if it
// is there, fails the trials of a contestant whose output is wrong. BENCH_PYTHON is the Python of `meter.py`.
import fs from 'node:fs';
import path from 'node:path';
import { rounds as runRounds, talker } from '../metered.mjs';
import { busySeconds } from '../trial.mjs';
import { HERE, sleep } from '../work.mjs';
import { CONTESTANTS, WORKS, buildOf, contestantOf, inCodec, inputOf, pathOf } from './contestants.mjs';

const LIMIT_MS = 120_000;
const HELD = 200;
/** What one pass of 250 pieces makes: bytes of the encoders, samples of the rest. A resampler may keep back 0.1 s. */
const MADE = {
  opus_decode_celt: [80_000], opus_decode_silk: [80_000], opus_encode: [20_500], g722_encode: [40_000], g722_decode: [80_000],
  resample_down: [80_000, 1600], resample_up: [240_000, 4800],
};

/** Runs a contestant under `meter.py` until `until` is true of what it printed and what `look` says. */
async function metered(one, args, log, until) {
  const meter = talker(process.env.BENCH_PYTHON ?? 'python', ['-I', 'meter.py', HERE, pathOf(one.name), ...args],
    { env: { ...one.env, METER_LOG: log } });
  const look = () => { meter.child.stdin.write('look\n'); return meter.next(); };
  try {
    const { began } = await meter.next();
    for (;;) {
      await sleep(50);
      const seen = await look();
      const printed = fs.readFileSync(log, 'utf8');
      const done = until(printed, seen);
      if (done) return { ...done, cpu_s: seen.cpu_s, private_ws_mb: seen.private_ws_mb };
      if (!seen.processes) throw new Error(`it ended with: ${printed.slice(-300)}`);
      if (Date.now() - began * 1000 > LIMIT_MS) throw new Error('it did not end');
    }
  } finally {
    meter.child.stdin.write('stop\n');
    await meter.next().catch(() => {});
    await meter.ended;
  }
}

const jsonIn = (text) => {
  const line = /^\{.*\}(?=\r?\n)/m.exec(text);
  return line && JSON.parse(line[0]);
};

async function timing(one, work, log) {
  const done = await metered(one, [WORKS[work].does, inputOf(one.name, work)], log,
    (printed, seen) => (seen.processes ? null : jsonIn(printed)));
  const [most, slack = 0] = MADE[work];
  const row = { us_per_frame: done.min_us, median_frame_us: done.median_us, rounds: done.rounds, cpu_s: done.cpu_s };
  if (done.made > most || done.made < most - slack) row.failed = `made ${done.made}, not ${most}`;
  return row;
}

async function memory(one, log) {
  const held = async (count) => metered(one, ['hold', String(count), inputOf(one.name, 'memory')], log,
    (printed) => jsonIn(printed));
  const none = await held(0);
  const all = await held(HELD);
  return {
    kb_per_codec: ((all.private_ws_mb - none.private_ws_mb) * 1024) / HELD, idle_mb: none.private_ws_mb,
    busy_mb: all.private_ws_mb, held: all.held, cpu_s: all.cpu_s,
  };
}

async function trial(name, work, wrong) {
  const one = contestantOf(name);
  const base = { server: name, work, calls: 1 };
  try {
    Object.assign(base, { build: buildOf(name), size_bytes: fs.statSync(pathOf(name)).size });
    const log = inCodec('logs', `${name}_${work}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const [busy, began] = [busySeconds(), Date.now()];
    const row = work === 'memory' ? await memory(one, log) : await timing(one, work, log);
    const seconds = (Date.now() - began) / 1000;
    const { cpu_s, ...rest } = row;
    if (wrong.has(`${name} ${work}`)) rest.failed ??= wrong.get(`${name} ${work}`);
    return { ...base, seconds, other_cores: (busySeconds() - busy - cpu_s) / seconds, ...rest };
  } catch (error) {
    return { ...base, failed: error.message };
  }
}

const [file, chosen, count, ...names] = process.argv.slice(2);
if (!Number(count)) throw new Error('node bench.mjs FILE WORK ROUNDS [NAME...]');
const quality = path.join(path.dirname(path.resolve(file)), 'quality.jsonl');
const wrong = new Map((fs.existsSync(quality) ? fs.readFileSync(quality, 'utf8').trim().split('\n').map(JSON.parse) : [])
  .filter((row) => row.wrong).map((row) => [`${row.server} ${row.work}`, row.wrong]));
const works = chosen === 'all' ? Object.keys(WORKS) : [chosen];
const takes = (work) => (names.length ? names : Object.keys(CONTESTANTS)).filter((name) => contestantOf(name).works.includes(work));
// A round goes through every work, so that a change in the load of the computer meets all of them.
for (let round = 0; round < Number(count); round++) {
  for (const work of works) {
    const all = takes(work);
    if (!all.length) continue;
    const turned = all.map((_, i) => all[(i + round) % all.length]);
    await runRounds(file, 1, turned, async (name) => ({ ...(await trial(name, work, wrong)), round }), (row) => [
      row.work, row.server, row.failed ?? (row.work === 'memory' ? `${row.kb_per_codec.toFixed(1)} KB` : `${row.us_per_frame.toFixed(3)} us`),
    ]);
  }
}
process.exit(0);
