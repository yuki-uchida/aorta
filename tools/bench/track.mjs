// node track.mjs run LIBRARY [COMMIT...] : measures our library at each COMMIT next to the others, adds the numbers to its
//   history and draws everything again. Without a COMMIT it takes the one that this computer measured last and the
//   newest one. Of each rival it takes the version measured last and those that were never measured. It does nothing if
//   there is nothing new. A computer that has never measured the library takes all commits of its history and all versions.
//   If it is stopped, the same command goes on where it was, unless something about the run is different now.
// node track.mjs add LIBRARY FILE COMMIT... : the same with the trials in FILE, which is what `run` leaves in the work folder.
// node track.mjs build LIBRARY [RIVAL...] : builds all versions of the rivals that aren't there yet, one after the other.
// node track.mjs draw : only draws again.
// node track.mjs newest : tells which rivals have a release that we haven't measured. It asks their registries.
// LIBRARY is a name in track/libraries.mjs. BENCH_ROUNDS is the number of trials of each contestant, 5 if it isn't set.
// A rival takes part if it has been built.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { contestantsOf } from './rivals.mjs';
import { buildAt, git, ROOT } from './track/build.mjs';
import { noteComputer } from './track/computer.mjs';
import { aboutOf, addSession, MACHINE, readHistory } from './track/history.mjs';
import { LIBRARIES } from './track/libraries.mjs';
import { reportNewest } from './track/newest.mjs';
import { writePages } from './track/page.mjs';
import { dropHalfLine, HERE, inWork, readTrials } from './work.mjs';

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 5);
const USAGE = `node track.mjs run|add|build ${Object.keys(LIBRARIES).join('|')} ..., or node track.mjs draw|newest`;
/** The last commit up to `commit` that changed something of the library. */
const lastChange = (commit, library) => git('log', '-1', '--format=%h', '--abbrev=7', commit, '--', ...LIBRARIES[library].paths);

/** The commits of ours to measure. `rest` are those that the caller named. */
function commitsFor(library, history, rest) {
  const last = history.findLast((row) => row.commit && row.machine === MACHINE)?.commit;
  const wanted = rest.length ? rest : [...(last ? [last] : history.filter((row) => row.commit).map((row) => row.commit)), 'HEAD'];
  const commits = [...new Set(wanted.map((commit) => lastChange(commit, library)))];
  return { commits, isNew: rest.length > 0 || commits.some((commit) => commit !== last) };
}

/**
 * The contestants of the others: of each the version that was measured last, for comparison, and all that never were.
 * A version of which a build is missing doesn't take part: its numbers would be those of the worse build.
 */
function rivalsFor(library, history) {
  const { home, bin, rivals } = LIBRARIES[library];
  const { isBuilt } = contestantsOf(home, bin);
  const missing = [];
  let isNew = false;
  const names = rivals.flatMap((rival) => {
    const { builds, releases } = aboutOf(library, rival);
    const measured = Object.keys(releases).filter((version) => history.some((row) => row.rival === rival && row.version === version && row.machine === MACHINE));
    return Object.keys(releases).filter((version) => !measured.includes(version) || version === measured.at(-1)).flatMap((version) => {
      const wanted = builds.map((build) => `${build}@${version}`);
      const absent = wanted.filter((one) => !isBuilt(one));
      missing.push(...absent);
      if (absent.length) return [];
      if (!measured.includes(version)) isNew = true;
      return wanted;
    });
  });
  if (missing.length) console.log('not built, so their versions are left out:', missing.join(', '));
  return { names, isNew };
}

/** Runs the `build.sh` of each rival for each version of which a build is missing. */
function buildRivals(library, chosen) {
  const { home, bin, rivals } = LIBRARIES[library];
  const { isBuilt } = contestantsOf(home, bin);
  for (const rival of chosen.length ? chosen : rivals) {
    const { builds, releases } = aboutOf(library, rival);
    for (const version of Object.keys(releases)) {
      if (builds.every((build) => isBuilt(`${build}@${version}`))) continue;
      console.log(`building ${rival}@${version}`);
      execFileSync('sh', [`${home}/${rival}/build.sh`, inWork(path.posix.dirname(bin), 'work', rival), version], { cwd: HERE, stdio: 'inherit' });
    }
  }
}

/** Leaves the trials in a folder of their own. If some are there, a run of the same kind was stopped, and this one goes on with them. */
function measure(library, commits, others) {
  const { own, paths, load, bench, bin, runs, prepare } = LIBRARIES[library];
  const names = [...commits.map((commit) => `aorta@${commit}`), ...others];
  // Trials that another version of the benchmark made can't join this session.
  const kind = createHash('sha256').update(JSON.stringify([MACHINE, names, runs, ROUNDS, git('rev-parse', 'HEAD:tools/bench')])).digest('hex').slice(0, 8);
  const file = inWork('results', `${library}_${commits[0]}_${commits.at(-1)}_${kind}`, 'trials.jsonl');
  if (!fs.existsSync(file)) {
    for (const commit of commits) buildAt(commit, own, bin, paths);
    if (load) execFileSync('blood', ['build', load, '--release', '-o', inWork(bin, 'load.exe')], { cwd: ROOT, stdio: 'ignore' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (prepare) execFileSync('node', [prepare, file, ...names], { cwd: HERE, stdio: 'inherit' });
  } else {
    dropHalfLine(file);
  }
  for (const run of runs) {
    execFileSync('node', [bench, file, ...run.map(String), String(ROUNDS), ...names], { cwd: HERE, stdio: 'inherit' });
  }
  return file;
}

const [command, library, ...rest] = process.argv.slice(2);
if (command === 'newest') {
  await reportNewest();
} else if (command === 'build' && LIBRARIES[library]) {
  buildRivals(library, rest);
} else if (command === 'draw') {
  writePages();
} else if (command === 'add' && LIBRARIES[library]) {
  const [file, ...commits] = rest;
  noteComputer(MACHINE);
  addSession(library, readTrials(file), commits.map((commit) => lastChange(commit, library)));
  writePages();
} else if (command === 'run' && LIBRARIES[library]) {
  const history = readHistory(library);
  const [ours, others] = [commitsFor(library, history, rest), rivalsFor(library, history)];
  if (!ours.isNew && !others.isNew) {
    console.log(`nothing is new in ${library}`);
    process.exit(0);
  }
  // First, because it may fail, and then no trials would be lost.
  noteComputer(MACHINE);
  const folder = path.dirname(measure(library, ours.commits, others.names));
  const ended = `${folder}_${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.renameSync(folder, ended);
  console.log(`the trials are in ${ended}`);
  addSession(library, readTrials(path.join(ended, 'trials.jsonl')), ours.commits);
  writePages();
} else {
  throw new Error(USAGE);
}
