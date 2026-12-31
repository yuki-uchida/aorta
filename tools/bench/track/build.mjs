// Builds our own contestant against the libraries as they were at some commit. It takes today's source of the
// contestant itself, so that two commits differ in nothing but the libraries. Each folder in `variants` next to the
// contestant has the files that were different for an earlier API, and in `before` the commit that ended it. Without
// one that fits, a commit for which today's source doesn't build gets the source of that time, or the first there was.
// A contestant that is tracked itself, such as the studio, is always the one of that commit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from '../work.mjs';

export const ROOT = path.resolve(HERE, '../..');
/** The same for every commit: small and fast at once, as a program is that somebody ships. */
const FLAGS = ['--opt', 's', '--lto', 'full'];
const LONGEST_BUILD_MS = 300_000;

const run = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
export const git = (...args) => run('git', args, ROOT).trim();

/** Copies `folder` as it is now into the tree of another commit, whose workspace may not know it yet. */
function overlay(tree, folder) {
  fs.rmSync(path.join(tree, folder), { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, folder), path.join(tree, folder), { recursive: true });
  const list = path.join(tree, 'workspace.blood');
  const text = fs.readFileSync(list, 'utf8');
  const members = [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]).filter((one) => one.includes('/'));
  const covers = (pattern) => pattern === folder || (pattern.endsWith('/*') && pattern.slice(0, -2) === path.posix.dirname(folder));
  if (!members.some(covers)) fs.writeFileSync(list, text.replace(/\]/, `, "${folder}"]`));
}

/** Leaves only `folders` in the workspace of `tree`, for a commit at which another library doesn't load. */
function narrow(tree, folders) {
  const list = path.join(tree, 'workspace.blood');
  const members = `members: [${folders.map((one) => `"${one}"`).join(', ')}]`;
  fs.writeFileSync(list, fs.readFileSync(list, 'utf8').replace(/members: \[[^\]]*\]/, members));
}

function contains(commit, earlier) {
  try {
    git('merge-base', '--is-ancestor', earlier, commit);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

/** The variant for the libraries at `commit`: of those whose API hadn't ended yet, the one that ended first. A source for
 * another API may build and then do something else, so that trying them in turn isn't enough. */
function variantFor(commit, folder) {
  const home = path.join(ROOT, path.dirname(folder), 'variants');
  if (!fs.existsSync(home)) return undefined;
  return fs.readdirSync(home)
    .map((name) => ({ files: path.join(home, name), before: fs.readFileSync(path.join(home, name, 'before'), 'utf8').trim() }))
    .filter(({ before }) => !contains(commit, before))
    .sort((a, b) => (contains(b.before, a.before) ? -1 : 1))[0]?.files;
}

/** The program of `folder` at `commit`, in `bin` of the work folder. It is built only once. `paths` are the folders
 * that it is made of. */
export function buildAt(commit, folder, bin, paths) {
  const program = inWork(bin, `aorta@${commit}.exe`);
  if (fs.existsSync(program)) return program;
  const tree = inWork('trees', commit);
  fs.mkdirSync(path.dirname(program), { recursive: true });
  // Of a build that was stopped, the tree stays. Its program would not be whole, so the new one is moved in place at the end.
  if (fs.existsSync(tree) && Date.now() - fs.statSync(tree).mtimeMs > LONGEST_BUILD_MS) fs.rmSync(tree, { recursive: true, force: true });
  git('worktree', 'add', '--force', '--force', '--detach', tree, commit);
  const built = path.join(tree, path.basename(program));
  try {
    const first = fs.existsSync(path.join(tree, folder)) ? commit : git('log', '--diff-filter=A', '--format=%h', '--', folder).split('\n').at(-1);
    const variant = variantFor(commit, folder);
    const today = () => { overlay(tree, folder); if (variant) fs.cpSync(variant, path.join(tree, folder), { recursive: true }); };
    const isTracked = paths.some((one) => folder === one || folder.startsWith(`${one}/`));
    const sources = isTracked ? [() => {}] : [
      today,
      () => { today(); narrow(tree, [...paths.filter((one) => fs.existsSync(path.join(tree, one))), folder]); },
      () => { fs.rmSync(path.join(tree, folder), { recursive: true }); run('git', ['checkout', first, '--', folder], tree); },
    ];
    const failures = [];
    for (const source of sources) {
      try {
        source();
        run('blood', ['build', folder, ...FLAGS, '-o', built], tree);
        fs.renameSync(built, program);
        return program;
      } catch (error) {
        failures.push(`${error.stdout ?? ''}${error.stderr ?? error.message}`.trim().split('\n').slice(0, 6).join('\n'));
      }
    }
    throw new Error(`${commit} doesn't build: ${failures[0]}`);
  } finally {
    git('worktree', 'remove', '--force', tree);
  }
}
