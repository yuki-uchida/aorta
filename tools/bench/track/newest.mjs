// Which rivals have a release that we haven't measured. `newest` in about.json says where to look: `crates:NAME`,
// `npm:NAME`, `pypi:NAME`, `go:MODULE`, `tags:OWNER/REPOSITORY` on GitHub, or `commits:OWNER/REPOSITORY` for one without
// releases, whose versions end with a commit.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { aboutOf } from './history.mjs';
import { LIBRARIES } from './libraries.mjs';

const run = promisify(execFile);

async function text(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.text();
}
const json = async (url) => JSON.parse(await text(url));

const numbersOf = (version) => version.split('.').map(Number);
function isLater(a, b) {
  const [x, y] = [numbersOf(a), numbersOf(b)];
  const at = x.findIndex((n, i) => n !== (y[i] ?? 0));
  return at >= 0 && x[at] > (y[at] ?? 0);
}
/** The highest of `names` that are nothing but a version, so without betas. A prefix as in `v1.2` or `go1.2` is fine. */
const highest = (names) => names.map((name) => name.match(/^[a-z]*(\d+(\.\d+)+)$/i)?.[1]).filter(Boolean).reduce((a, b) => (isLater(b, a) ? b : a), '0');

/** Where the index of crates.io has a crate. */
const cratePath = (name) => (name.length < 4 ? `${name.length}/${name.length === 3 ? `${name[0]}/` : ''}${name}` : `${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`);
/** The Go proxy writes a capital letter as `!` and the small one. */
const goPath = (module) => module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
const listed = async (...args) => (await run('git', ['ls-remote', ...args], { maxBuffer: 1 << 26 })).stdout.trim().split('\n');

const LOOK = {
  crates: async (name) => highest((await text(`https://index.crates.io/${cratePath(name)}`)).trim().split('\n').map((line) => JSON.parse(line)).filter((one) => !one.yanked).map((one) => one.vers)),
  npm: async (name) => (await json(`https://registry.npmjs.org/${name}/latest`)).version,
  pypi: async (name) => (await json(`https://pypi.org/pypi/${name}/json`)).info.version,
  go: async (module) => highest([(await json(`https://proxy.golang.org/${goPath(module)}/@latest`)).Version]),
  tags: async (repository) => highest((await listed('--tags', '--refs', `https://github.com/${repository}`)).map((line) => line.split('refs/tags/')[1])),
  commits: async (repository) => (await listed(`https://github.com/${repository}`, 'HEAD'))[0],
};

export async function reportNewest() {
  const rivals = Object.entries(LIBRARIES).flatMap(([library, { rivals: names }]) => names.map((rival) => ({ library, rival })));
  const [out, unknown] = [[], []];
  await Promise.all(rivals.map(async ({ library, rival }) => {
    const { newest, releases } = aboutOf(library, rival);
    const last = Object.keys(releases).at(-1);
    const [where, name] = newest.split(/:(.*)/);
    try {
      const there = await LOOK[where](name);
      const isMeasured = where === 'commits' ? there.startsWith(last.split('-').at(-1)) : !isLater(there, last);
      if (!isMeasured) out.push(`${rival} ${there.slice(0, 12)} (${library})`);
      console.log(`${library}: ${rival} ${isMeasured ? `${last} is the newest` : `${there.slice(0, 12)} is out, ${last} was measured`}`);
    } catch (error) {
      unknown.push(`${rival} (${library})`);
      console.log(`${library}: ${rival}: ${error.message}`);
    }
  }));
  console.log(`${out.join(', ') || 'none'} to measure${unknown.length ? `, but ${unknown.join(', ')} couldn't be looked up` : ''}`);
}
