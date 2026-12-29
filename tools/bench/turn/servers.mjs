// How each TURN server of the comparison is started. A server NAME is `turn/bin/NAME.exe PORT` in the work folder,
// unless `servers/NAME/command.json` says otherwise, here or in the work folder: `{"run": [PROGRAM, ARG...], "env": {}}`,
// with `{bin}`, `{here}` (the folder of that file) and `{port}` filled in. A path to an .exe works too.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from '../work.mjs';

const BIN = inWork('turn/bin');

export function commandOf(server, port) {
  if (server.endsWith('.exe')) return { run: [path.resolve(server), String(port)], env: {} };
  const here = [path.join(HERE, 'turn/servers', server), inWork('turn/servers', server)].find((folder) => fs.existsSync(path.join(folder, 'command.json')));
  if (!here) return { run: [path.join(BIN, `${server}.exe`), String(port)], env: {} };
  const fill = (text) => text.replaceAll('{bin}', BIN).replaceAll('{here}', here).replaceAll('{port}', String(port));
  const { run, env = {} } = JSON.parse(fs.readFileSync(path.join(here, 'command.json'), 'utf8'));
  return { run: run.map(fill), env: Object.fromEntries(Object.entries(env).map(([name, value]) => [name, fill(value)])) };
}

/** The first digits of the hash of the files that are started, so that a table never mixes two builds. */
export function buildOf(run) {
  const hash = createHash('sha256');
  for (const part of run) if (fs.statSync(part, { throwIfNoEntry: false })?.isFile()) hash.update(fs.readFileSync(part));
  return hash.digest('hex').slice(0, 12);
}
