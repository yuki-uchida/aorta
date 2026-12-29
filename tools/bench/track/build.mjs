// Builds our own contestant against the libraries as they were at some commit. It takes today's source of the
// contestant itself, so that two commits differ in nothing but the libraries. If today's doesn't fit the libraries of
// then, it tries each folder in `variants` next to the contestant, which has the files that were different, and at last
// the source of that time, or the first there was.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from '../work.mjs';

export const ROOT = path.resolve(HERE, '../..');
/** The same for every commit: small and fast at once, as a program is that somebody ships. */
const FLAGS = ['--opt', 's', '--lto', 'full'];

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

function variantsOf(folder) {
  const home = path.join(ROOT, path.dirname(folder), 'variants');
  return fs.existsSync(home) ? fs.readdirSync(home).map((name) => path.join(home, name)) : [];
}

/** The program of `folder` at `commit`, in `bin` of the work folder. It is built only once. */
export function buildAt(commit, folder, bin) {
  const program = inWork(bin, `aorta@${commit}.exe`);
  if (fs.existsSync(program)) return program;
  const tree = inWork('trees', commit);
  fs.mkdirSync(path.dirname(program), { recursive: true });
  git('worktree', 'add', '--force', '--detach', tree, commit);
  try {
    const first = fs.existsSync(path.join(tree, folder)) ? commit : git('log', '--diff-filter=A', '--format=%h', '--', folder).split('\n').at(-1);
    const sources = [
      () => overlay(tree, folder),
      ...variantsOf(folder).map((variant) => () => { overlay(tree, folder); fs.cpSync(variant, path.join(tree, folder), { recursive: true }); }),
      () => { fs.rmSync(path.join(tree, folder), { recursive: true }); run('git', ['checkout', first, '--', folder], tree); },
    ];
    const failures = [];
    for (const source of sources) {
      try {
        source();
        run('blood', ['build', folder, ...FLAGS, '-o', program], tree);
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
