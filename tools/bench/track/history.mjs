// The history of a library is `docs/benchmark/history/LIBRARY.jsonl`: one line for each contestant of each session.
// A session is one run in which all contestants took turns, so only its own numbers can be compared exactly.
//   ours:   {"session", "machine", "commit", "date", "change", "also", "values": {METRIC: [lowest, median, highest, trials]}}
//           `also` are the other changes to the library since the commit before in the same session.
//   others: {"session", "machine", "rival", "version", "values"}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contestantsOf } from '../rivals.mjs';
import { checkSession, counted, median, nameOf, readRows } from '../work.mjs';
import { git, ROOT } from './build.mjs';
import { LIBRARIES } from './libraries.mjs';

const fileOf = (library) => path.join(ROOT, 'docs/benchmark/history', `${library}.jsonl`);
/** Numbers of two computers never share a chart. */
export const MACHINE = process.env.BENCH_MACHINE ?? `${os.cpus()[0].model.trim()}, ${os.version()}`;
/** Finer than any number that is shown, or it would be rounded twice. */
const round = (x) => Number(x.toPrecision(7));
/** Fewer trials that did their work say too little. */
const LEAST_TRIALS = 3;
/** If the same programs cost this many times what they did last time, it was the computer. */
const MOST_SLOWDOWN = 1.15;
/** Fewer programs than this may have changed by themselves. */
const LEAST_REPEATED = 3;
/** Memory and size don't depend on how busy the computer is. */
const isTime = ({ unit }) => /^(µs|ms|% of a core)/.test(unit);

export const readHistory = (library) => readRows(fileOf(library));

export function aboutOf(library, rival) {
  const { home, bin } = LIBRARIES[library];
  const about = contestantsOf(home, bin).aboutOf(rival);
  return { builds: [rival], ...about };
}

/** The numbers of a contestant in the raw `rows` of a session. */
function valuesOf(library, contestant, rows) {
  const good = rows.filter((row) => nameOf(row) === contestant && !row.failed);
  const values = {};
  for (const { key, work, of } of LIBRARIES[library].metrics) {
    if (!work) {
      const bytes = good.find((row) => row.size_bytes)?.size_bytes;
      if (bytes) { const mb = round(bytes / 1e6); values[key] = [mb, mb, mb, 1]; }
      continue;
    }
    const first = [work].flat().find((one) => good.some((row) => row.work === one));
    const found = counted(good.filter((row) => row.work === first)).map((row) => row[of]).filter(Number.isFinite);
    if (found.length >= LEAST_TRIALS) values[key] = [round(Math.min(...found)), round(median(found)), round(Math.max(...found)), found.length];
  }
  return values;
}

/** For each metric the numbers of the build of a rival with the lowest median, of itself or of the metric it goes `with`. */
function bestOf(library, builds) {
  return Object.fromEntries(LIBRARIES[library].metrics.flatMap(({ key, with: leader = key }) => {
    const best = builds.filter((values) => values[leader]).sort((a, b) => a[leader][1] - b[leader][1])[0];
    return best?.[key] ? [[key, best[key]]] : [];
  }));
}

/**
 * What took longer in the session `now` than in `before` for the programs that are in both. A busy computer can make all
 * of them slower even in trials in which it looked quiet. Few programs may have a number, so all numbers together count too.
 */
export function slowdowns(before, now, metrics) {
  const isSame = (a, b) => ['machine', 'commit', 'rival', 'version'].every((key) => a[key] === b[key]);
  const timesOf = (row, { key }) => {
    const last = row.values[key] && before.findLast((old) => isSame(old, row) && old.values[key]);
    const times = last ? row.values[key][1] / last.values[key][1] : NaN;
    return Number.isFinite(times) ? [times] : [];
  };
  const judge = (title, chosen) => {
    // One number for each program, or one with many versions or kinds of work could outvote the others.
    const programs = [...Map.groupBy(now, (row) => row.rival ?? 'aorta').values()]
      .map((rows) => rows.flatMap((row) => chosen.flatMap((metric) => timesOf(row, metric)))).filter((times) => times.length).map(median);
    const middle = median(programs);
    return programs.length >= LEAST_REPEATED && middle > MOST_SLOWDOWN ? [`${title}: ${middle.toFixed(2)} times`] : [];
  };
  const timed = metrics.filter(isTime);
  return [...timed.flatMap((metric) => judge(metric.title, [metric])), ...judge('all together', timed)];
}

/**
 * Turns the raw rows of a run into a session at the end of the history. The newest commit has to have a number for
 * everything, or the next run would take it for measured.
 */
export function addSession(library, rows, commits) {
  checkSession(rows);
  const newest = valuesOf(library, `aorta@${commits.at(-1)}`, rows);
  const missing = LIBRARIES[library].metrics.filter(({ key }) => !newest[key]).map(({ title }) => title);
  if (missing.length) throw new Error(`too few good trials of ${commits.at(-1)} for: ${missing.join(', ')}`);
  const history = readHistory(library);
  const session = Math.max(0, ...history.map((row) => row.session)) + 1;
  const measured = new Set(rows.map(nameOf));
  const subjectOf = (commit) => git('show', '-s', '--format=%s', commit);
  const alsoIn = (commit, before) => git('log', '--format=%s', `${before}..${commit}^`, '--', ...LIBRARIES[library].paths).split('\n').filter(Boolean);
  const sinceFirst = (commit) => (commit === commits[0] ? [] : [...alsoIn(commit, commits[0]), subjectOf(commits[0])]);
  const ofCommit = (commit) => valuesOf(library, `aorta@${commit}`, rows);
  // The changes in a commit without numbers belong to the next one that has some.
  const ours = commits.filter((commit) => Object.keys(ofCommit(commit)).length).map((commit, i, kept) => ({
    session, machine: MACHINE, commit, date: git('show', '-s', '--format=%cs', commit), change: subjectOf(commit),
    also: i ? alsoIn(commit, kept[i - 1]) : sinceFirst(commit),
    values: ofCommit(commit),
  }));
  const others = LIBRARIES[library].rivals.flatMap((rival) => {
    const { builds, releases } = aboutOf(library, rival);
    return Object.keys(releases)
      .map((version) => ({ version, present: builds.map((build) => `${build}@${version}`).filter((one) => measured.has(one)) }))
      .filter(({ present }) => present.length)
      .map(({ version, present }) => ({ session, machine: MACHINE, rival, version, values: bestOf(library, present.map((one) => valuesOf(library, one, rows))) }));
  });
  const found = [...ours, ...others].filter((row) => Object.keys(row.values).length);
  const slower = slowdowns(history, found, LIBRARIES[library].metrics);
  if (slower.length) {
    throw new Error(`the same programs cost more than last time, so the computer was busy (${slower.join(', ')}). `
      + 'Measure again when it is quiet, or give it another name in BENCH_MACHINE if it has changed for good');
  }
  fs.mkdirSync(path.dirname(fileOf(library)), { recursive: true });
  fs.appendFileSync(fileOf(library), found.map((row) => `${JSON.stringify(row)}\n`).join(''));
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
