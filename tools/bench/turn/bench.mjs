// node bench.mjs FILE WORK ALLOCATIONS SECONDS ROUNDS SERVER... : gives each TURN server the same work in turn, and adds
// a line of JSON per trial to FILE. WORK is channel, indication, bulk, allocate or idle, see load/main.blood, and a
// SERVER is NAME@VERSION, see `rivals.mjs`. The load program is `turn/bin/load.exe` in the work folder.
// `rounds` in ../metered.mjs says how they take turns. A trial that went wrong is written down as `failed`.
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';
import { measuredBy, metered, otherCores, rounds as runRounds, skewed, talker, untilFree, wait } from '../metered.mjs';
import { contestantsOf } from '../rivals.mjs';
import { inWork } from '../work.mjs';

const { buildOf, bytesOf, commandOf } = contestantsOf('turn/servers', 'turn/bin');
const LOAD = inWork('turn/bin/load.exe');
const PORT = Number(process.env.BENCH_PORT ?? 45950);
/** Longer than any honest run. A load program that is still there then waits for something that never comes. */
const LIMIT_MS = 120_000;
const PROBE_MS = 20;
const PACKET = 1200;
/** The load program and the server go before what else runs on the computer. */
const PRIORITY = os.constants.priority.PRIORITY_ABOVE_NORMAL;
const PRIORITY_CLASS = 0x8000;

const isFree = () => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4');
  socket.on('error', () => resolve(false));
  socket.bind(PORT, '127.0.0.1', () => socket.close(() => resolve(true)));
});

/** Whether the server answers an Allocate without a password, as every TURN server does. */
const answers = () => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4');
  const done = (said) => { clearTimeout(timer); socket.close(); resolve(said); };
  const timer = setTimeout(() => done(false), PROBE_MS);
  socket.on('message', () => done(true));
  socket.on('error', () => done(false));
  socket.send(Buffer.concat([Buffer.from('000300082112a442', 'hex'), randomBytes(12), Buffer.from('0019000411000000', 'hex')]), PORT, '127.0.0.1');
});

/** The part of the packets of a call that a trial may lose. */
const MOST_LOSS = 0.01;
/** Packets of a client in `channel` and `indication`, half of them from its peer. */
const PER_SECOND = 100;

/** What the measured time cost, for each kind of work. `back` is what came back in it. */
function costOf(work, allocations, time, spent, back, before, after) {
  const percent = (spent / time) * 100;
  if (work === 'channel' || work === 'indication') return { us_per_packet: (spent / back) * 1e6, cpu_percent: percent };
  if (work === 'bulk') {
    // Each echo has gone through the server twice.
    const megabytes = (back * 2 * PACKET) / 1e6;
    return { ms_per_mb: (spent * 1e3) / megabytes, mb_per_s: megabytes / time, us_per_packet: (spent / (back * 2)) * 1e6, cpu_percent: percent };
  }
  if (work === 'allocate') return { ms_per_allocation: (spent / back) * 1e3, allocations_per_s: back / time, cpu_percent: percent };
  return { kb_per_allocation: ((after.private_ws_mb - before.idle_mb) * 1024) / allocations, cpu_percent: percent };
}

/** Why a trial doesn't count, if it doesn't. */
function faultOf(work, allocations, time, back, over, troubles) {
  const lost = over.sent - over.back;
  if (troubles.length) return `${troubles.length} times: ${troubles[0]}`;
  if (over.wrong || over.twice) return `${over.wrong} wrong and ${over.twice} doubled packets`;
  if (over.failed) return `${over.failed} allocations failed`;
  if (work !== 'allocate' && over.proven < allocations) return `${over.proven} of ${allocations} allocations carried packets both ways`;
  // What `bulk` loses is replaced, and how much that was is part of the result.
  if (work !== 'bulk' && lost > over.sent * MOST_LOSS) return `${lost} of ${over.sent} never came back`;
  if (work !== 'idle' && !back) return 'nothing came back in the measured time';
  if ((work === 'channel' || work === 'indication') && back < 0.97 * allocations * PER_SECOND * time) return `only ${(back / time).toFixed(0)} a second came through`;
  return undefined;
}

async function measure(look, idle_mb, work, allocations, seconds) {
  const troubles = [];
  const load = talker(LOAD, [String(PORT), work, String(allocations), String(seconds)]);
  const limit = setTimeout(() => load.child.kill(), LIMIT_MS + seconds * 1000);
  try {
    os.setPriority(load.child.pid, PRIORITY);
    const began = await wait(load, 'begin', troubles);
    const before = await look(load);
    const ended = await wait(load, 'end', troubles);
    const after = await look(load);
    const over = await wait(load, 'over', troubles);
    const [time, spent, back] = [after.at - before.at, after.cycles_s - before.cycles_s, ended.back - began.back];
    const row = {
      ...costOf(work, allocations, time, spent, back, { idle_mb }, after),
      cpu_percent_by_windows: ((after.cpu_s - before.cpu_s) / time) * 100, measured_s: time, measured_back: back, busy_mb: after.private_ws_mb, median_us: ended.median_us, p99_us: ended.p99_us, max_us: ended.max_us,
      sent: over.sent, back: over.back, lost: over.sent - over.back, lost_percent: over.sent ? (1 - over.back / over.sent) * 100 : 0, lost_up: over.lost_up, lost_down: over.lost_down, wrong: over.wrong, twice: over.twice, late: over.late, unsent: over.unsent,
      load_lag_p99_us: ended.lag_p99_us, load_handling_percent: ended.handling_percent, other_cores: otherCores(before, after),
    };
    const failed = faultOf(work, allocations, time, back, over, troubles) ?? skewed(time, seconds, [began]);
    if (failed) row.failed = failed;
    return row;
  } finally {
    clearTimeout(limit);
    load.child.kill();
    await load.ended;
  }
}

async function trial(row) {
  const { server, work, allocations, seconds } = row;
  await untilFree(PORT, isFree);
  const { run, env } = commandOf(server, PORT);
  return metered(row, {
    run, env: { ...env, METER_PRIORITY_CLASS: String(PRIORITY_CLASS) }, log: inWork('logs', `turn_${path.basename(server)}.log`), ready: answers,
    measure: (look) => measure(look, row.idle_mb, work, allocations, seconds),
  });
}

const KEYS = { channel: 'us_per_packet', indication: 'us_per_packet', bulk: 'ms_per_mb', allocate: 'ms_per_allocation', idle: 'kb_per_allocation' };
const [file, work, ...rest] = process.argv.slice(2);
const [allocations, seconds, rounds] = rest.map(Number);
const servers = rest.slice(3);
if (!KEYS[work] || !servers.length) throw new Error('node bench.mjs FILE channel|indication|bulk|allocate|idle ALLOCATIONS SECONDS ROUNDS SERVER...');
const begun = servers.map((server) => ({
  server, build: buildOf(server, PORT), size_bytes: bytesOf(server), work, allocations, seconds, measured_by: measuredBy(LOAD),
}));
await runRounds(file, rounds, begun, trial, (row) => [
  path.basename(row.server), row.failed ?? `${row[KEYS[work]].toFixed(3)} ${KEYS[work]}, ${row.busy_mb.toFixed(2)} MB, p99 ${row.p99_us} us, lost ${row.lost}, others ${row.other_cores.toFixed(1)}`,
]);
process.exit(0);
