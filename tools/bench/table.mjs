// node table.mjs FILE... : the tables of a benchmark that runs a server under a load program (rtc/bench.mjs, turn/bench.mjs).
// One table for each kind of work, with the median of the trials and the lowest and the highest in brackets.
// Trials that went wrong are counted and left out.
import fs from 'node:fs';
import path from 'node:path';
import { median } from './work.mjs';

const COSTS = {
  ms_per_mb: 'CPU per MB, ms', us_per_packet: 'CPU per packet, µs', ms_per_connection: 'CPU per connection, ms',
  ms_per_allocation: 'CPU per allocation, ms', kb_per_allocation: 'Memory per allocation, KB',
  us_per_request: 'CPU per request, µs', us_per_message: 'CPU per message, µs', kb_per_connection: 'Memory per connection, KB',
  size_kb: 'Program, KB', ns_per_op: 'Time per operation, ns',
  us_per_frame: 'CPU per 20 ms of audio, µs', kb_per_codec: 'Memory per decoder and encoder, KB',
};

const text = (x) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));

function cell(trials, value) {
  const values = trials.map(value).filter(Number.isFinite);
  if (!values.length) return '';
  return `${text(median(values))} (${text(Math.min(...values))} to ${text(Math.max(...values))})`;
}

const rows = process.argv.slice(2).flatMap((file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
const tables = Map.groupBy(rows, (row) => `${row.work}, ${row.calls ?? row.allocations} at a time`);
for (const [title, all] of tables) {
  const good = all.filter((row) => !row.failed);
  const key = Object.keys(COSTS).find((name) => good.some((row) => name in row));
  if (!key) continue;
  const names = [...Map.groupBy(all, (row) => path.basename(row.echo ?? row.server, '.exe'))]
    .map(([name, trials]) => ({ name, trials: trials.filter((row) => !row.failed), failed: trials.filter((row) => row.failed).length }))
    .map((one) => ({ ...one, cost: one.trials.length ? median(one.trials.map((row) => row[key])) : Infinity }))
    .sort((a, b) => a.cost - b.cost);
  console.log(`\n${title}\n\n| | ${COSTS[key]} | Memory, MB | Delay, median, ms | 99 %, ms | Lost, % | Trials |`);
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const { name, trials, failed } of names) {
    console.log(`| ${[
      name, cell(trials, (row) => row[key]), cell(trials, (row) => row.busy_mb), cell(trials, (row) => (row.median_us || undefined) / 1000),
      cell(trials, (row) => (row.p99_us || undefined) / 1000), cell(trials, (row) => (row.sent ? (1 - row.back / row.sent) * 100 : undefined)),
      failed ? `${trials.length}, ${failed} failed` : trials.length,
    ].join(' | ')} |`);
  }
}
