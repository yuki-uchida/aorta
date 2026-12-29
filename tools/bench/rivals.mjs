// The contestants of a benchmark: ours, and the programs in a folder of rivals. A contestant is NAME@VERSION, ours is
// aorta@COMMIT, and its program is NAME@VERSION.exe in the `bin` folder of the benchmark. If it is started in another way,
// `FOLDER/NAME/command.json` says how: `{"run": [PROGRAM, ARG...], "env": {}}`, with these filled in: `{port}`, `{here}` (the
// folder of that file), `{version}`, `{bin}`, `{program}` (NAME@VERSION.exe in it) and `{files}` (the folder NAME@VERSION in it).
// `FOLDER/NAME/about.json` tells what the rival is and which versions of it are measured, from old to new.
// A name with one more ending than its program, such as soxr_hq for soxr, is that program with other settings. The
// benchmark itself knows them.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from './work.mjs';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function contestantsOf(folder, bin) {
  const home = (name) => path.join(HERE, folder, name);
  const programs = inWork(bin);

  function programOf(contestant) {
    const [name, version] = contestant.split('@');
    const parts = name.split('_');
    const files = parts.map((_, i) => path.join(programs, `${parts.slice(0, parts.length - i).join('_')}@${version}.exe`));
    return files.find((file) => fs.existsSync(file)) ?? files[0];
  }

  function commandOf(contestant, port) {
    if (contestant.endsWith('.exe')) return { run: [path.resolve(contestant), String(port)], env: {} };
    const [name, version] = contestant.split('@');
    const here = home(name);
    const program = programOf(contestant);
    if (!fs.existsSync(path.join(here, 'command.json'))) return { run: [program, String(port)], env: {} };
    const places = { port: String(port), here, version, bin: programs, program, files: path.join(programs, contestant) };
    const fill = (text) => text.replace(/\{(port|here|version|bin|program|files)\}/g, (_, place) => places[place]);
    const { run, env = {} } = readJson(path.join(here, 'command.json'));
    return { run: run.map(fill), env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, fill(value)])) };
  }

  return {
    commandOf,
    programOf,
    /**
     * The first digits of a hash of how a contestant is started: its arguments, its environment, and what is in the
     * files that the arguments name, alone or as `--option=FILE`. So a table never mixes two builds or two ways of
     * starting one. What is in a file that only the environment names doesn't count.
     */
    buildOf(contestant, port) {
      const { run, env } = commandOf(contestant, port);
      const hash = createHash('sha256').update(JSON.stringify([run.slice(1), env]));
      for (const part of run) {
        const file = part.slice(part.startsWith('-') ? part.indexOf('=') + 1 : 0);
        if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) hash.update(fs.readFileSync(file));
      }
      return hash.digest('hex').slice(0, 12);
    },
    /** Whether everything is there that it needs to start. */
    isBuilt: (contestant) => commandOf(contestant, 0).run.filter((part) => path.isAbsolute(part)).every((part) => fs.existsSync(part)),
    aboutOf: (name) => readJson(path.join(home(name), 'about.json')),
  };
}
