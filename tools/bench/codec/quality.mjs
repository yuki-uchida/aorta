// node quality.mjs FILE [NAME...] : how right and how good the output of each contestant is, one line of JSON each.
// The work is done once and without timing; `quality.py` judges it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HERE } from '../work.mjs';
import { CONTESTANTS, buildOf, inCodec, inputOf, newestRival, pathOf } from './contestants.mjs';

const [file, ...names] = process.argv.slice(2);
const chosen = names.length ? names : Object.keys(CONTESTANTS);
const job = (name) => ({ name, exe: pathOf(name), env: CONTESTANTS[name].env, build: buildOf(name) });
const jobs = chosen.flatMap((name) => CONTESTANTS[name].works.filter((work) => work !== 'memory')
  .map((work) => ({ ...job(name), work, input: inputOf(name, work) })));
fs.writeFileSync(inCodec('jobs.json'), JSON.stringify({ jobs, reference_decoder: job(newestRival('libopus_plain')), reference_g722: job(newestRival('spandsp')) }));
execFileSync(inCodec('venv/Scripts/python.exe'), ['-I', path.join(HERE, 'codec/quality.py'), inCodec(), path.resolve(file)], { stdio: 'inherit' });
