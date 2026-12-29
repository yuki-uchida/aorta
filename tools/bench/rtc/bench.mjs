// node bench.mjs FILE WORK CALLS SECONDS ROUNDS ECHO... : gives each echo the same work in turn, and adds a line of JSON per trial to FILE.
// WORK is audio, data, bulk or connect, see load/main.blood. An ECHO is NAME@VERSION, see `rivals.mjs`, or a path to an .exe.
// The order moves on by one each round. A trial that went wrong is written down as `failed` and not repeated.
import net from 'node:net';
import path from 'node:path';
import { metered, rounds as runRounds, talker, untilFree, wait } from '../metered.mjs';
import { busySeconds } from '../trial.mjs';
import { contestantsOf } from '../rivals.mjs';
import { inWork } from '../work.mjs';

const { buildOf, commandOf } = contestantsOf('rtc/echoes', 'rtc/bin');
const PORT = Number(process.env.BENCH_PORT ?? 45900);
/** Longer than any honest run. A client that is still there then waits for something that never comes. */
const LIMIT_MS = 120_000;
const LARGE = 16_384;

const accepts = () => new Promise((resolve) => {
  const socket = net.connect(PORT, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

async function measure(look, work, calls, seconds) {
  const troubles = [];
  const load = talker(inWork('rtc/bin/load.exe'), [String(PORT), String(calls), String(seconds), work]);
  const limit = setTimeout(() => load.child.kill(), LIMIT_MS + seconds * 1000);
  try {
    const began = await wait(load, 'begin', troubles);
    const [before, busy] = [await look(), busySeconds()];
    const ended = await wait(load, 'end', troubles);
    const after = await look();
    const others = busySeconds() - busy - (after.cpu_s - before.cpu_s);
    const over = work === 'connect' ? ended : await wait(load, 'over', troubles);
    const [time, spent] = [after.at - before.at, after.cycles_s - before.cycles_s];
    const back = ended.back - began.back;
    const cost = {
      audio: { cpu_per_call: (spent / time / calls) * 100, us_per_packet: (spent / back) * 1e6 },
      data: { cpu_per_call: (spent / time / calls) * 100, us_per_packet: (spent / back) * 1e6 },
      bulk: { ms_per_mb: (spent / (back * LARGE)) * 1e9, mb_per_s: (back * LARGE) / 1e6 / time },
      connect: { ms_per_connection: (spent / ended.connected) * 1e3, connections: ended.connected },
    }[work];
    const row = {
      ...cost, busy_mb: after.private_ws_mb, median_us: ended.median_us, p99_us: ended.p99_us,
      sent: over.sent, back: over.back, wrong: over.wrong, other_cores: others / time,
    };
    // `connect` ends each call as soon as audio comes back, so what it counts belongs to calls that are still being made.
    const lost = work === 'bulk' || work === 'connect' ? 0 : over.sent - over.back;
    if (troubles.length) row.failed = `${troubles.length} times: ${troubles[0]}`;
    else if (over.wrong) row.failed = `${over.wrong} wrong messages`;
    else if (lost > over.sent / 1000) row.failed = `${lost} of ${over.sent} never came back`;
    else if (work === 'connect' ? !ended.connected : !back) row.failed = 'nothing came back';
    return row;
  } finally {
    clearTimeout(limit);
    load.child.kill();
    await load.ended;
  }
}

export async function trial(echo, work, calls, seconds) {
  await untilFree(PORT, async () => !(await accepts()));
  const { run, env } = commandOf(echo, PORT);
  return metered({ echo, build: buildOf(echo, PORT), work, calls, seconds }, {
    run, env, log: inWork('logs', `rtc_${path.basename(echo)}.log`), ready: accepts,
    measure: (look) => measure(look, work, calls, seconds),
  });
}

const [file, work, ...rest] = process.argv.slice(2);
const [calls, seconds, rounds] = rest.map(Number);
const KEYS = { audio: 'us_per_packet', data: 'us_per_packet', bulk: 'ms_per_mb', connect: 'ms_per_connection' };
await runRounds(file, rounds, rest.slice(3), (echo) => trial(echo, work, calls, seconds), (row) => [
  path.basename(row.echo), row.failed ?? `${row[KEYS[work]].toFixed(3)} ${KEYS[work]}, ${row.busy_mb.toFixed(2)} MB, others ${row.other_cores.toFixed(1)}`,
]);
process.exit(0);
