// node prepare.mjs FILE NAME... : what has to be there before `bench.mjs` can add trials of NAME... to FILE: the
// recordings, what the decoders read, and the quality of each contestant in the file that `qualityOf` names. The files
// that are read are only made once, so that later sessions do the same work.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HERE } from '../work.mjs';
import { inCodec, qualityOf, WORKS } from './contestants.mjs';

const [file, ...names] = process.argv.slice(2);
const run = (program, ...args) => execFileSync(program, args, { cwd: path.join(HERE, 'codec'), stdio: 'inherit' });

fs.mkdirSync(inCodec('data'), { recursive: true });
if (!fs.existsSync(inCodec('data/speech48.wav'))) run('powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'speak.ps1', inCodec('data'));
if (!fs.existsSync(inCodec('venv/Lib/site-packages/pesq'))) run('sh', 'python.sh', inCodec());
if (!Object.values(WORKS).every(({ input }) => fs.existsSync(inCodec('data', input)))) run('node', 'data.mjs', names.findLast((name) => name.startsWith('aorta@')));
run('node', 'quality.mjs', qualityOf(file), ...names);
