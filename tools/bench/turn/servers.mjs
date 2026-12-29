// How each TURN server of the comparison is started. A server NAME is `turn/bin/NAME.exe PORT` in the work folder,
// unless `servers/NAME/command.json` says otherwise, here or in the work folder: `{"run": [PROGRAM, ARG...], "env": {}}`,
// with `{bin}`, `{here}` (the folder of that file), `{program}` (`turn/bin/NAME.exe`) and `{port}` filled in. NAME@COMMIT is
// started like NAME, but is the program NAME@COMMIT.exe. A path to an .exe works too.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from '../work.mjs';

const BIN = inWork('turn/bin');

export function commandOf(server, port) {
  if (server.endsWith('.exe')) return { run: [path.resolve(server), String(port)], env: {} };
  const [name] = server.split('@');
  const here = [path.join(HERE, 'turn/servers', name), inWork('turn/servers', name)].find((folder) => fs.existsSync(path.join(folder, 'command.json')));
  const program = path.join(BIN, `${server}.exe`);
  if (!here) return { run: [program, String(port)], env: {} };
  const fill = (text) => text.replaceAll('{bin}', BIN).replaceAll('{here}', here).replaceAll('{program}', program).replaceAll('{port}', String(port));
  const { run, env = {} } = JSON.parse(fs.readFileSync(path.join(here, 'command.json'), 'utf8'));
  return { run: run.map(fill), env: Object.fromEntries(Object.entries(env).map(([name, value]) => [name, fill(value)])) };
}

/**
 * The first digits of a hash of how a server is started: its arguments, its environment, and what is in the files
 * that the arguments name, alone or as `--option=FILE`. So a table never mixes two builds or two ways of starting
 * one. What is in a file that only the environment names doesn't count.
 */
export function buildOf(server, port) {
  const { run, env } = commandOf(server, port);
  const hash = createHash('sha256').update(JSON.stringify([run.slice(1), env]));
  for (const part of run) {
    const file = part.slice(part.startsWith('-') ? part.indexOf('=') + 1 : 0);
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) hash.update(fs.readFileSync(file));
  }
  return hash.digest('hex').slice(0, 12);
}
