// Who takes part in which work of the codec benchmark, and how each one is run. The versions of a rival are the
// `releases` of its about.json; the builds of ours are whatever `past.sh` put into the bin folder.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, inWork } from '../work.mjs';

export const inCodec = (...parts) => inWork('codec', ...parts);

/** Our earlier commits, oldest first. ca52579 is the parent of f675411. */
export const PAST = ['ca52579', 'f675411', '61da215', 'd76fddf', '10e4c8f', 'ebddd3a', '33cca6d', 'd189660'];

/** Each work: the program's name for it and the file that it reads. */
export const WORKS = {
  opus_decode_celt: { does: 'opus_decode', input: 'celt32.opk' },
  opus_decode_silk: { does: 'opus_decode', input: 'silk24.opk' },
  opus_encode: { does: 'opus_encode', input: 'speech16.f32' },
  resample_down: { does: 'resample_down', input: 'speech48.f32' },
  resample_up: { does: 'resample_up', input: 'speech16.f32' },
  g722_encode: { does: 'g722_encode', input: 'speech16.f32' },
  g722_decode: { does: 'g722_decode', input: 'speech.g722' },
  memory: { does: 'hold', input: 'speech16.f32' },
};

const aboutOf = (rival) => JSON.parse(fs.readFileSync(path.join(HERE, 'codec/rivals', rival, 'about.json'), 'utf8'));
export const RIVALS = Object.fromEntries(['libopus', 'pion', 'speexdsp', 'soxr', 'rubato', 'spandsp'].map((name) => [name, aboutOf(name)]));

const contestants = {};
/** `name` is what runs and `version` which build of it; `program` is the file name before the `@`. */
function add(name, version, program, works, env = {}, inputs = {}) {
  const full = `${name}@${version}`;
  contestants[full] = { name: full, family: name, version, exe: `${program}@${version}.exe`, works, env, inputs };
}

const built = fs.existsSync(inCodec('bin'))
  ? fs.readdirSync(inCodec('bin')).map((file) => /^aorta@(.+)\.exe$/.exec(file)?.[1]).filter(Boolean) : [];
const newer = built.filter((commit) => !PAST.includes(commit));
for (const commit of [...PAST, ...newer]) add('aorta', commit, 'aorta', Object.keys(WORKS));
/** The build of ours that writes the packets which all decode. */
export const OURS = `aorta@${newer.at(-1) ?? PAST.at(-1)}`;

const newestOf = (rival) => Object.keys(RIVALS[rival].releases).at(-1);
const OPUS = ['opus_decode_celt', 'opus_decode_silk', 'opus_encode'];
for (const version of Object.keys(RIVALS.libopus.releases)) {
  // The build without intrinsics, only of the newest release.
  for (const program of version === newestOf('libopus') ? ['libopus', 'libopus_plain'] : ['libopus']) {
    add(program, version, program, ['opus_decode_celt', 'opus_decode_silk']);
    for (const app of ['celt', 'voip']) {
      for (const complexity of [0, 5, 10]) {
        // One memory trial for each build is enough: the state of an encoder has one size.
        const works = app === 'voip' && complexity === 10 ? ['opus_encode', 'memory'] : ['opus_encode'];
        add(`${program}_${app}_c${complexity}`, version, program, works, { OPUS_APP: app, OPUS_COMPLEXITY: String(complexity) });
      }
    }
  }
}
// Pion decodes only, so its memory is that of a decoder alone.
for (const version of Object.keys(RIVALS.pion.releases)) {
  add('pion', version, 'pion', [...OPUS.filter((work) => work !== 'opus_encode'), 'memory'], {}, { memory: 'celt32.opk' });
}
for (const [rival, settings] of Object.entries({
  speexdsp: { speexdsp_q4: { SPEEX_QUALITY: '4' }, speexdsp_q10: { SPEEX_QUALITY: '10' } },
  soxr: { soxr_hq: { SOXR_RECIPE: 'hq' }, soxr_lq: { SOXR_RECIPE: 'lq' } },
  rubato: { rubato_fft: { RUBATO: 'fft' }, rubato_sinc: { RUBATO: 'sinc' } },
})) {
  for (const version of Object.keys(RIVALS[rival].releases)) {
    for (const [name, env] of Object.entries(settings)) add(name, version, rival, ['resample_down', 'resample_up'], env);
  }
}
for (const version of Object.keys(RIVALS.spandsp.releases)) add('spandsp', version, 'spandsp', ['g722_encode', 'g722_decode']);

export const CONTESTANTS = contestants;

export function contestantOf(name) {
  const one = contestants[name];
  if (!one) throw new Error(`no contestant ${name}`);
  return one;
}

export const pathOf = (name) => inCodec('bin', contestantOf(name).exe);
export const inputOf = (name, work) => inCodec('data', contestantOf(name).inputs[work] ?? WORKS[work].input);
export const buildOf = (name) => createHash('sha256').update(fs.readFileSync(pathOf(name))).digest('hex').slice(0, 12);
export const newestRival = (name) => `${name}@${newestOf(name.startsWith('libopus') ? 'libopus' : name.split('_')[0])}`;
