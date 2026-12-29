// node track.mjs run LIBRARY [COMMIT...] : measures our library at each COMMIT next to the others, adds the numbers to its
//   history and draws everything again. Without a COMMIT it takes the one that this computer measured last and the
//   newest one, and does nothing if nothing has changed between them that the library is made of. A computer that has
//   never measured the library takes all commits of its history.
// node track.mjs add LIBRARY FILE COMMIT... : the same with the trials in FILE, which is what `run` leaves in the work folder.
// node track.mjs draw : only draws again.
// LIBRARY is a name in track/libraries.mjs. BENCH_ROUNDS is the number of trials of each contestant, 5 if it isn't set.
// Rivals take part if they have been built, see docs/benchmark/tracking.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildAt, git, ROOT } from './track/build.mjs';
import { addSession, MACHINE, readHistory, readRows } from './track/history.mjs';
import { LIBRARIES } from './track/libraries.mjs';
import { writePages } from './track/page.mjs';
import { HERE, inWork } from './work.mjs';

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 5);
/** The last commit up to `commit` that changed something of the library. */
const lastChange = (commit, library) => git('log', '-1', '--format=%h', '--abbrev=7', commit, '--', ...LIBRARIES[library].paths);

/** Whether everything is there that a contestant needs to start. */
function isBuilt({ run }) {
  return run.filter((part) => path.isAbsolute(part)).every((part) => fs.existsSync(part));
}

async function measure(library, commits) {
  const { own, load, bench, contestants, bin, runs, rivals } = LIBRARIES[library];
  for (const commit of commits) buildAt(commit, own, bin);
  if (load) execFileSync('blood', ['build', load, '--release', '-o', inWork(bin, 'load.exe')], { cwd: ROOT, stdio: 'ignore' });
  const { commandOf } = await import(`./${contestants}`);
  const others = Object.values(rivals).flat();
  const present = others.filter((name) => isBuilt(commandOf(name, 0)));
  if (present.length < others.length) console.log('not built, so left out:', others.filter((name) => !present.includes(name)).join(', '));
  const file = inWork('results', `${library}_${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const run of runs) {
    execFileSync('node', [bench, file, ...run.map(String), String(ROUNDS), ...commits.map((commit) => `aorta@${commit}`), ...present], { cwd: HERE, stdio: 'inherit' });
  }
  return file;
}

const [command, library, ...rest] = process.argv.slice(2);
if (command !== 'draw') {
  if (!['run', 'add'].includes(command) || !LIBRARIES[library]) throw new Error(`node track.mjs run|add ${Object.keys(LIBRARIES).join('|')} ..., or node track.mjs draw`);
  const file = command === 'add' ? rest.shift() : null;
  const points = readHistory(library).filter((row) => row.commit);
  const last = points.findLast((row) => row.machine === MACHINE)?.commit;
  const wanted = rest.length ? rest : [...(last ? [last] : points.map((row) => row.commit)), 'HEAD'];
  const commits = [...new Set(wanted.map((commit) => lastChange(commit, library)))];
  if (!rest.length && commits.length === 1 && last) {
    console.log(`nothing has changed in ${library} since ${last}`);
    process.exit(0);
  }
  const trials = file ?? await measure(library, commits);
  addSession(library, readRows(trials), commits);
  console.log(`the trials are in ${trials}`);
}
writePages();
