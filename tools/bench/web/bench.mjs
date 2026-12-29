// node bench.mjs FILE WORK CONNECTIONS SECONDS ROUNDS NAME... : gives each contestant the same work in turn, and adds a
// line of JSON per trial to FILE. WORK is http, http_new, ws or idle (see load/main.blood), or inside (the library
// alone, without sockets: only ours and tungstenite can). For http_new, CONNECTIONS is how many load programs run, each
// with one request on its way. A NAME is NAME@VERSION, see ../rivals.mjs; `NAME_mt` is that program with more threads.
// `rounds` in ../metered.mjs says how they take turns. A trial that went wrong is written down as `failed`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { measuredBy, metered, otherCores, rounds as runRounds, skewed, talker, untilFree, wait } from '../metered.mjs';
import { contestantsOf } from '../rivals.mjs';
import { inWork } from '../work.mjs';

const { bytesOf, commandOf, buildOf } = contestantsOf('web/rivals', 'web/bin');
const LOAD = inWork('web/bin/load.exe');

const PORT = Number(process.env.BENCH_PORT ?? 46150);
/** Longer than any honest run. A load program that is still there then waits for something that never comes. */
const LIMIT_MS = 120_000;
/** Windows retries a refused connect for two seconds, so an attempt is given up long before that. */
const PROBE_MS = 10;
/** The load program and the server go before what else runs on the computer. */
const PRIORITY = os.constants.priority.PRIORITY_ABOVE_NORMAL;
const PRIORITY_CLASS = 0x8000;
/** How many load programs share the connections. One alone would be the limit of the fastest servers. */
const LOADS = { http: 2, ws: 1, idle: 1 };
const MESSAGES_PER_SECOND = 50;
const REQUEST = 'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n';

/** Whether something at the port answers a request within `ms`. */
const answers = (ms) => new Promise((resolve) => {
  const socket = net.connect(PORT, '127.0.0.1', () => socket.write(REQUEST));
  const done = (said) => { clearTimeout(timer); socket.destroy(); resolve(said); };
  const timer = setTimeout(() => done(false), ms);
  socket.once('data', () => done(true));
  socket.on('error', () => done(false));
});

const sum = (lines, key) => lines.reduce((total, line) => total + line[key], 0);
const most = (lines, key) => Math.max(...lines.map((line) => line[key]));

/** What the measured time cost. `back` is what came back in it. */
function costOf(work, connections, spent, time, back, idle_mb, after) {
  const cpu_percent = (spent / time) * 100;
  if (work === 'http' || work === 'http_new') return { us_per_request: (spent / back) * 1e6, requests_per_s: back / time, cpu_percent };
  if (work === 'ws') return { us_per_message: (spent / back) * 1e6, messages_per_s: back / time, cpu_percent };
  return { kb_per_connection: ((after.private_ws_mb - idle_mb) * 1024) / connections, cpu_percent };
}

function faultOf(work, connections, seconds, time, back, began, over, troubles) {
  if (troubles.length) return `${troubles.length} times: ${troubles[0]}`;
  const wrong = sum(over, 'wrong') + sum(over, 'failed');
  if (wrong) return `${wrong} wrong answers or lost connections`;
  if (sum(over, 'back') !== sum(over, 'sent')) return `${sum(over, 'sent') - sum(over, 'back')} of ${sum(over, 'sent')} never came back`;
  if (work !== 'idle' && !back) return 'nothing came back in the measured time';
  if (work === 'ws' && back < 0.95 * connections * MESSAGES_PER_SECOND * time) return `only ${(back / time).toFixed(0)} messages a second came back`;
  return work === 'idle' ? undefined : skewed(time, seconds, began);
}

async function measure(look, idle_mb, work, connections, seconds) {
  const troubles = [];
  const count = LOADS[work] ?? connections;
  const each = work === 'http_new' ? 1 : connections / count;
  if (!Number.isInteger(each)) throw new Error(`${connections} connections can't be shared by ${count} load programs`);
  const loads = Array.from({ length: count }, () => talker(LOAD, [String(PORT), work, String(each), String(seconds)]));
  const all = (event) => Promise.all(loads.map((load) => wait(load, event, troubles)));
  const limit = setTimeout(() => loads.forEach((load) => load.child.kill()), LIMIT_MS + seconds * 1000);
  try {
    for (const load of loads) os.setPriority(load.child.pid, PRIORITY);
    const began = await all('begin');
    const before = await look(...loads);
    const ended = await all('end');
    const after = await look(...loads);
    const over = await all('over');
    const [time, spent, back] = [after.at - before.at, after.cycles_s - before.cycles_s, sum(ended, 'back') - sum(began, 'back')];
    const row = {
      ...costOf(work, connections, spent, time, back, idle_mb, after), busy_mb: after.private_ws_mb,
      // The median of the load programs' medians, and the worst of their 99 %.
      median_us: work === 'idle' ? undefined : ended.map((line) => line.median_us).sort((a, b) => a - b)[count >> 1],
      p99_us: work === 'idle' ? undefined : most(ended, 'p99_us'),
      sent: sum(over, 'sent'), back: sum(over, 'back'),
      load_lag_p99_us: work === 'ws' ? most(ended, 'lag_p99_us') : undefined,
      load_handling_percent: work === 'http_new' ? undefined : most(ended, 'handling_percent'),
      other_cores: otherCores(before, after),
    };
    const failed = faultOf(work, connections, seconds, time, back, began, over, troubles);
    if (failed) row.failed = failed;
    return row;
  } finally {
    clearTimeout(limit);
    for (const load of loads) load.child.kill();
    await Promise.all(loads.map((load) => load.ended));
  }
}

/** How `server` is started. */
function commandFor(server, port) {
  const { run, env } = commandOf(server, port);
  return { run: server.split('@')[0].endsWith('_mt') ? [...run, 'mt'] : run, env };
}

const rowOf = (server, work, connections, seconds) => ({ server, build: buildOf(server, PORT), size_bytes: bytesOf(server), work, calls: connections, seconds });

async function trial(row) {
  const { server, work, calls: connections, seconds } = row;
  await untilFree(PORT, async () => !(await answers(200)));
  const { run, env } = commandFor(server, PORT);
  return metered(row, {
    run, env: { ...env, METER_PRIORITY_CLASS: String(PRIORITY_CLASS) }, log: inWork('logs', `web_${server}.log`),
    ready: () => answers(PROBE_MS), measure: (look) => measure(look, row.idle_mb, work, connections, seconds),
  });
}

/** Writes a row for each thing that the library of `server` does without sockets. Each row has its own `work`. */
function timeInside(file, server, round) {
  const [program, ...args] = commandFor(server, 'inside').run;
  for (const line of execFileSync(program, args).toString().trim().split('\n')) {
    const row = { round, ...rowOf(server, 'inside', 1, 0), ...JSON.parse(line) };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    console.log(round, server, row.work, `${row.ns_per_op.toFixed(2)} ns`);
  }
}

const KEYS = { http: 'us_per_request', http_new: 'us_per_request', ws: 'us_per_message', idle: 'kb_per_connection' };

const [file, work, connections, seconds, count, ...servers] = process.argv.slice(2);
if (!(KEYS[work] || work === 'inside') || !servers.length) throw new Error('node bench.mjs FILE http|http_new|ws|idle|inside CONNECTIONS SECONDS ROUNDS NAME...');
if (work === 'inside') {
  for (let round = 0; round < Number(count); round++) for (const server of servers) timeInside(file, server, round);
  process.exit(0);
}
const begun = servers.map((server) => ({ ...rowOf(server, work, Number(connections), Number(seconds)), measured_by: measuredBy(LOAD) }));
await runRounds(file, Number(count), begun, trial, (row) => [
  work, row.server,
  row.failed ?? `${row[KEYS[work]].toFixed(2)} ${KEYS[work]}, ${row.busy_mb.toFixed(2)} MB${row.p99_us ? `, p99 ${row.p99_us} us` : ''}, others ${row.other_cores.toFixed(1)}`,
]);
process.exit(0);
