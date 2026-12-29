// The history of a library is `docs/benchmark/history/LIBRARY.jsonl`: one line for each contestant of each session.
// A session is one run in which all contestants took turns, so only its own numbers can be compared exactly.
//   ours:   {"session", "machine", "commit", "date", "change", "values": {METRIC: [lowest, median, highest, trials]}}
//   others: {"session", "machine", "rival", "values"}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inWork, median } from '../work.mjs';
import { git, ROOT } from './build.mjs';
import { LIBRARIES } from './libraries.mjs';

const fileOf = (library) => path.join(ROOT, 'docs/benchmark/history', `${library}.jsonl`);
/** Numbers of two computers never share a chart. */
export const MACHINE = process.env.BENCH_MACHINE ?? `${os.cpus()[0].model.trim()}, ${os.version()}`;
const round = (x) => Number(x.toPrecision(4));

export function readRows(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
export const readHistory = (library) => readRows(fileOf(library));

/** The numbers of the contestant `name` in the raw `rows` of a session. */
function valuesOf(library, name, rows) {
  const { metrics, bin } = LIBRARIES[library];
  const values = {};
  for (const { key, work, of } of metrics) {
    if (!work) {
      const program = inWork(bin, `${name}.exe`);
      if (fs.existsSync(program)) { const mb = round(fs.statSync(program).size / 1e6); values[key] = [mb, mb, mb, 1]; }
      continue;
    }
    const found = rows.filter((row) => (row.echo ?? row.server) === name && row.work === work && !row.failed).map((row) => row[of]);
    if (found.length) values[key] = [round(Math.min(...found)), round(median(found)), round(Math.max(...found)), found.length];
  }
  return values;
}

/** For each metric the build of a rival with the lowest median. */
function bestOf(builds) {
  const best = {};
  for (const values of builds) for (const [key, value] of Object.entries(values)) if (!best[key] || value[1] < best[key][1]) best[key] = value;
  return best;
}

/** Turns the raw rows of a run into a session at the end of the history. */
export function addSession(library, rows, commits) {
  const before = readHistory(library);
  const session = Math.max(0, ...before.map((row) => row.session)) + 1;
  const ours = commits.map((commit) => ({
    session, machine: MACHINE, commit, date: git('show', '-s', '--format=%cs', commit), change: git('show', '-s', '--format=%s', commit),
    values: valuesOf(library, `aorta@${commit}`, rows),
  }));
  const others = Object.entries(LIBRARIES[library].rivals).map(([rival, builds]) => ({
    session, machine: MACHINE, rival, values: bestOf(builds.map((name) => valuesOf(library, name, rows))),
  }));
  const lines = [...ours, ...others].filter((row) => Object.keys(row.values).length).map((row) => `${JSON.stringify(row)}\n`);
  fs.mkdirSync(path.dirname(fileOf(library)), { recursive: true });
  fs.appendFileSync(fileOf(library), lines.join(''));
}

/** What the charts and tables of `library` show: our points in order and the newest numbers of each rival, from the computer that measured last. */
export function storyOf(library) {
  const all = readHistory(library);
  const { machine } = all.at(-1);
  const rows = all.filter((row) => row.machine === machine);
  const points = rows.filter((row) => row.commit);
  const numbers = new Map([...new Set(points.map((point) => point.commit))].map((commit, i) => [commit, i + 1]));
  const rivals = new Map(rows.filter((row) => row.rival).map((row) => [row.rival, row.values]));
  return { machine, points: points.map((point) => ({ ...point, number: numbers.get(point.commit) })), rivals };
}
