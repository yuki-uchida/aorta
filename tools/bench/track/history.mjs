// The history of a library is `docs/benchmark/history/LIBRARY.jsonl`: one line for each contestant of each session.
// A session is one run in which all contestants took turns, so only its own numbers can be compared exactly.
//   ours:   {"session", "machine", "commit", "date", "change", "values": {METRIC: [lowest, median, highest, trials]}}
//   others: {"session", "machine", "rival", "version", "values"}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contestantsOf } from '../rivals.mjs';
import { median } from '../work.mjs';
import { git, ROOT } from './build.mjs';
import { LIBRARIES } from './libraries.mjs';

const fileOf = (library) => path.join(ROOT, 'docs/benchmark/history', `${library}.jsonl`);
/** Numbers of two computers never share a chart. */
export const MACHINE = process.env.BENCH_MACHINE ?? `${os.cpus()[0].model.trim()}, ${os.version()}`;
const round = (x) => Number(x.toPrecision(4));
const nameOf = (row) => row.echo ?? row.server;

export function readRows(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
export const readHistory = (library) => readRows(fileOf(library));

export function aboutOf(library, rival) {
  const { home, bin } = LIBRARIES[library];
  const about = contestantsOf(home, bin).aboutOf(rival);
  return { builds: [rival], ...about };
}

/** The numbers of a contestant in the raw `rows` of a session. */
function valuesOf(library, contestant, rows) {
  const { metrics, home, bin } = LIBRARIES[library];
  const values = {};
  for (const { key, work, of } of metrics) {
    if (!work) {
      const program = contestantsOf(home, bin).programOf(contestant);
      if (fs.existsSync(program)) { const mb = round(fs.statSync(program).size / 1e6); values[key] = [mb, mb, mb, 1]; }
      continue;
    }
    const good = rows.filter((row) => nameOf(row) === contestant && !row.failed);
    const first = [work].flat().find((one) => good.some((row) => row.work === one));
    const found = good.filter((row) => row.work === first).map((row) => row[of]);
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
  const session = Math.max(0, ...readHistory(library).map((row) => row.session)) + 1;
  const measured = new Set(rows.map(nameOf));
  const ours = commits.map((commit) => ({
    session, machine: MACHINE, commit, date: git('show', '-s', '--format=%cs', commit), change: git('show', '-s', '--format=%s', commit),
    values: valuesOf(library, `aorta@${commit}`, rows),
  }));
  const others = LIBRARIES[library].rivals.flatMap((rival) => {
    const { builds, releases } = aboutOf(library, rival);
    return Object.keys(releases)
      .map((version) => ({ version, present: builds.map((build) => `${build}@${version}`).filter((one) => measured.has(one)) }))
      .filter(({ present }) => present.length)
      .map(({ version, present }) => ({ session, machine: MACHINE, rival, version, values: bestOf(present.map((one) => valuesOf(library, one, rows))) }));
  });
  const lines = [...ours, ...others].filter((row) => Object.keys(row.values).length).map((row) => `${JSON.stringify(row)}\n`);
  fs.mkdirSync(path.dirname(fileOf(library)), { recursive: true });
  fs.appendFileSync(fileOf(library), lines.join(''));
}

/**
 * What the charts and tables of `library` show, from the computer that measured last. `points` are ours in order.
 * `rivals` have their versions from old to new, each with its latest numbers, and `before`: the numbers of the version
 * before it in the same session.
 */
export function storyOf(library) {
  const all = readHistory(library);
  const { machine } = all.at(-1);
  const rows = all.filter((row) => row.machine === machine);
  const points = rows.filter((row) => row.commit);
  const numbers = new Map([...new Set(points.map((point) => point.commit))].map((commit, i) => [commit, i + 1]));
  const rivals = LIBRARIES[library].rivals.filter((rival) => rows.some((row) => row.rival === rival)).map((rival) => {
    const about = aboutOf(library, rival);
    const own = rows.filter((row) => row.rival === rival);
    const known = Object.keys(about.releases).filter((version) => own.some((row) => row.version === version));
    const versions = known.map((version, i) => {
      const latest = own.findLast((row) => row.version === version);
      const pair = i && own.filter((row) => row.version === version).findLast((row) => own.some((one) => one.session === row.session && one.version === known[i - 1]));
      return {
        version, ...about.releases[version], values: latest.values, now: pair || undefined,
        before: pair ? own.find((one) => one.session === pair.session && one.version === known[i - 1]) : undefined,
      };
    });
    return { ...about, rival, versions, values: versions.at(-1).values };
  });
  return { machine, points: points.map((point) => ({ ...point, number: numbers.get(point.commit) })), rivals };
}
