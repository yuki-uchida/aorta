// Which rivals have a release that we haven't measured. `newest` in about.json says where to look.
import { aboutOf } from './history.mjs';
import { LIBRARIES } from './libraries.mjs';

async function json(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.json();
}
/** The Go proxy writes a capital letter as `!` and the small one. */
const goPath = (module) => module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);

const LOOK = {
  crates: async (name) => (await json(`https://crates.io/api/v1/crates/${name}`)).crate.max_stable_version,
  npm: async (name) => (await json(`https://registry.npmjs.org/${name}/latest`)).version,
  pypi: async (name) => (await json(`https://pypi.org/pypi/${name}/json`)).info.version,
  go: async (module) => (await json(`https://proxy.golang.org/${goPath(module)}/@latest`)).Version,
  github: async (repository) => (await json(`https://api.github.com/repos/${repository}/releases/latest`)).tag_name,
};
const plain = (version) => version.replace(/^[^0-9]*/, '');

export async function reportNewest() {
  const rivals = Object.entries(LIBRARIES).flatMap(([library, { rivals: names }]) => names.map((rival) => ({ library, rival })));
  await Promise.all(rivals.map(async ({ library, rival }) => {
    const { newest, releases } = aboutOf(library, rival);
    const last = Object.keys(releases).at(-1);
    if (!newest) return console.log(`${library}: ${rival} has no releases to look for, ${last} was measured`);
    const [where, ...name] = newest.split(':');
    const there = await LOOK[where](name.join(':')).catch((error) => { console.log(`${library}: ${rival}: ${error.message}`); });
    if (there) console.log(`${library}: ${rival} ${plain(there) === plain(last) ? `${last} is the newest` : `${there} is out, ${last} was measured`}`);
  }));
}
