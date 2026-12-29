// node bench.mjs FILE WORK CONNECTIONS SECONDS ROUNDS NAME... : gives each echo server the same work in turn, and adds a
// line of JSON per trial to FILE. WORK is tcp, flood, udp or idle, see load/main.blood. A NAME is NAME@VERSION, see
// ../rivals.mjs, or a path to an .exe. The order moves on by one each round. A trial that went wrong is written down
// as `failed` and not repeated.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { metered, rounds as runRounds, talker, untilFree, wait } from '../metered.mjs';
import { contestantsOf } from '../rivals.mjs';
import { busySeconds } from '../trial.mjs';
import { inWork } from '../work.mjs';

const PORT = Number(process.env.BENCH_PORT ?? 46100);
/** One load program can't keep a fast server busy when every message waits for the last. */
const FLOOD_LOADERS = Number(process.env.BENCH_LOADERS ?? 2);
/** Longer than any honest run. A load program that is still there then waits for something that never comes. */
const LIMIT_MS = 120_000;
const PRIORITY = os.constants.priority.PRIORITY_ABOVE_NORMAL;
const PRIORITY_CLASS = 0x8000;
/** The meter is read a moment after the load program says so. More than this part of the time apart spoils a trial. */
const MOST_SKEW = 0.05;
const RATE = 50;

const { commandOf, buildOf } = contestantsOf('evloop/rivals', 'evloop/bin');

const accepts = () => new Promise((resolve) => {
  const socket = net.connect(PORT, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

const sum = (lines, key) => lines.reduce((total, line) => total + line[key], 0);
const most = (lines, key) => Math.max(...lines.map((line) => line[key]));

/** Why a trial doesn't count, if it doesn't. */
function faultOf(work, connections, seconds, time, back, over, troubles) {
  if (troubles.length) return `${troubles.length} times: ${troubles[0]}`;
  if (sum(over, 'wrong')) return `${sum(over, 'wrong')} wrong messages`;
  if (sum(over, 'lost_peers')) return `${sum(over, 'lost_peers')} connections ended`;
  const lost = sum(over, 'sent') - sum(over, 'back');
  if (lost) return `${lost} of ${sum(over, 'sent')} never came back`;
  if (work === 'idle') return sum(over, 'back') === connections ? undefined : `${sum(over, 'back')} of ${connections} answered`;
  if (!back) return 'nothing came back in the measured time';
  if (work !== 'flood' && back < 0.97 * connections * RATE * seconds) return `only ${back} messages in the measured time: the load was too slow`;
  if (Math.abs(time / seconds - 1) > MOST_SKEW) return `the meter was read for ${((time / seconds - 1) * 100).toFixed(0)} % more time than the work took`;
  return undefined;
}

async function measure(look, idle_mb, work, connections, seconds) {
  const troubles = [];
  const count = work === 'flood' ? FLOOD_LOADERS : 1;
  const loads = Array.from({ length: count }, (_, i) => {
    const share = Math.floor(connections / count) + (i < connections % count ? 1 : 0);
    return talker(inWork('evloop/bin/load.exe'), [String(PORT), work, String(share), String(seconds)]);
  });
  const limit = setTimeout(() => loads.forEach((load) => load.child.kill()), LIMIT_MS + seconds * 1000);
  const all = (event) => Promise.all(loads.map((load) => wait(load, event, troubles)));
  try {
    loads.forEach((load) => os.setPriority(load.child.pid, PRIORITY));
    const began = await all('begin');
    const [before, busy] = [await look(), busySeconds()];
    const ended = await all('end');
    const after = await look();
    const others = busySeconds() - busy - (after.cpu_s - before.cpu_s);
    const over = await all('over');
    const [time, spent] = [after.at - before.at, after.cycles_s - before.cycles_s];
    const back = sum(ended, 'back') - sum(began, 'back');
    const cost = {
      tcp: { us_per_message: (spent / back) * 1e6 },
      flood: { us_per_message: (spent / back) * 1e6, msgs_per_s: back / time, load_percent: most(ended, 'handling_percent') },
      udp: { us_per_packet: (spent / back) * 1e6 },
      idle: { kb_per_connection: ((after.private_ws_mb - idle_mb) * 1024) / connections },
    }[work];
    const row = {
      ...cost, cpu_percent: (spent / time) * 100, busy_mb: after.private_ws_mb, measured_s: time, measured_back: back,
      sent: sum(over, 'sent'), back: sum(over, 'back'), wrong: sum(over, 'wrong'),
    };
    if (work !== 'idle') {
      row.median_us = Math.round(sum(ended, 'median_us') / count);
      row.p99_us = most(ended, 'p99_us');
    }
    if (work === 'tcp' || work === 'udp') row.load_lag_p99_us = most(ended, 'lag_p99_us');
    row.other_cores = others / time;
    const failed = faultOf(work, connections, seconds, time, back, over, troubles);
    if (failed) row.failed = failed;
    return row;
  } finally {
    clearTimeout(limit);
    loads.forEach((load) => load.child.kill());
    await Promise.all(loads.map((load) => load.ended));
  }
}

const builds = new Map();

async function trial(name, work, connections, seconds) {
  await untilFree(PORT, async () => !(await accepts()));
  const { run, env } = commandOf(name, PORT);
  if (!builds.has(name)) builds.set(name, buildOf(name, PORT));
  const row = { server: name, build: builds.get(name), work, calls: connections, seconds };
  return metered(row, {
    run, env: { ...env, METER_PRIORITY_CLASS: String(PRIORITY_CLASS) }, log: inWork('logs', `evloop_${path.basename(name)}.log`), ready: accepts,
    measure: (look) => measure(look, row.idle_mb, work, connections, seconds),
  });
}

const KEYS = { tcp: 'us_per_message', flood: 'us_per_message', udp: 'us_per_packet', idle: 'kb_per_connection' };
const [file, work, ...rest] = process.argv.slice(2);
const [connections, seconds, rounds] = rest.map(Number);
const names = rest.slice(3);
if (!KEYS[work] || !connections || !seconds || !rounds || !names.length) throw new Error('node bench.mjs FILE tcp|flood|udp|idle CONNECTIONS SECONDS ROUNDS NAME...');
await runRounds(file, rounds, names, (name) => trial(name, work, connections, seconds), (row) => [
  row.server,
  row.failed ?? `${row[KEYS[work]].toFixed(2)} ${KEYS[work]}, ${row.cpu_percent.toFixed(1)} % CPU, ${row.busy_mb.toFixed(2)} MB`
    + `${row.median_us === undefined ? '' : `, ${row.median_us}/${row.p99_us} us`}${row.msgs_per_s ? `, ${row.msgs_per_s.toFixed(0)} msg/s, load ${row.load_percent} %` : ''}`
    + `, others ${row.other_cores.toFixed(1)}`,
]);
process.exit(0);
