// node report.mjs TRIALS QUALITY : the codec benchmark as Markdown tables, one for each work, with the median of
// the trials' fastest rounds (and the lowest and highest), and one by version. Failed trials are counted and left out.
import fs from 'node:fs';
import { median } from '../work.mjs';
import { CONTESTANTS, RIVALS, WORKS, contestantOf } from './contestants.mjs';

const [trialsFile, qualityFile] = process.argv.slice(2);
const linesOf = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
const trials = linesOf(trialsFile);
const quality = new Map(linesOf(qualityFile).map((row) => [`${row.server} ${row.work}`, row]));

const text = (x) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
const spread = (values) => (values.length ? `${text(median(values))} (${text(Math.min(...values))} to ${text(Math.max(...values))})` : '');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map((_, i) => (i ? '---:' : '---')).join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');

const QUALITY = {
  opus_decode_celt: [['SNR to libopus, dB', 'snr_db']],
  opus_decode_silk: [['SNR to libopus, dB', 'snr_db']],
  opus_encode: [['PESQ-WB', 'pesq_wb'], ['SNR, dB', 'snr_db'], ['Segmental SNR, dB', 'segmental_snr_db']],
  resample_down: [['Ripple to 7 kHz, dB', 'ripple_db'], ['At 7 kHz, dB', 'gain_7000_db'], ['Folded back from 9 kHz up, dB', 'alias_db']],
  resample_up: [['Ripple to 7 kHz, dB', 'ripple_db'], ['At 7 kHz, dB', 'gain_7000_db'], ['Images, dB', 'alias_db']],
};

const results = Map.groupBy(trials, (row) => `${row.work} ${row.server}`);
const valueOf = (row) => (row.work === 'memory' ? row.kb_per_codec : row.us_per_frame);
const goodOf = (work, name) => (results.get(`${work} ${name}`) ?? []).filter((row) => !row.failed);
const namesOf = (work) => [...new Set(trials.filter((row) => row.work === work).map((row) => row.server))];
const costOf = (work, name) => { const all = goodOf(work, name); return all.length ? median(all.map(valueOf)) : Infinity; };

for (const work of Object.keys(WORKS)) {
  const names = namesOf(work).sort((a, b) => costOf(work, a) - costOf(work, b));
  if (!names.length) continue;
  const columns = QUALITY[work] ?? [];
  const head = work === 'memory'
    ? ['', 'KB per decoder and encoder', 'Private memory with 200, MB', 'Program, KB', 'Trials']
    : ['', 'CPU per 20 ms, fastest round, µs', 'Median round, µs', ...columns.map(([title]) => title), 'Trials'];
  const rows = names.map((name) => {
    const [all, good] = [results.get(`${work} ${name}`), goodOf(work, name)];
    const count = all.length > good.length ? `${good.length}, ${all.length - good.length} failed: ${all.find((row) => row.failed).failed}` : good.length;
    if (work === 'memory') {
      return [name, spread(good.map(valueOf)), spread(good.map((row) => row.busy_mb)), good[0] ? (good[0].size_bytes / 1024).toFixed(0) : '', count];
    }
    const measured = quality.get(`${name} ${work}`) ?? {};
    return [name, spread(good.map(valueOf)), spread(good.map((row) => row.median_frame_us)), ...columns.map(([, key]) => measured[key] ?? ''), count];
  });
  console.log(`\n### ${work}\n\n${table(head, rows)}`);
}

console.log('\n### By version\n\nµs of CPU per 20 ms (memory: KB per codec), the median of the trials; oldest version first, ours by commit.\n');
const byFamily = Map.groupBy(trials, (row) => (contestantOf(row.server).family.startsWith('libopus') ? 'libopus'
  : contestantOf(row.server).family.split('_')[0]));
for (const [rival, all] of byFamily) {
  const versions = rival === 'aorta'
    ? Object.values(CONTESTANTS).filter((one) => one.family === 'aorta').map((one) => one.version)
    : Object.keys(RIVALS[rival].releases);
  const titles = versions.map((v) => (RIVALS[rival] ? `${v} (${RIVALS[rival].releases[v].date})` : v));
  // The order of the trials moves round, so the commits are put back in the order of the list of contestants.
  const lines = [...Map.groupBy(all, (row) => `${row.work}, ${contestantOf(row.server).family}`).entries()].sort().map(([title, rows]) => {
    const { work } = rows[0];
    const { family } = contestantOf(rows[0].server);
    return [title, ...versions.map((v) => { const cost = costOf(work, `${family}@${v}`); return cost === Infinity ? '' : text(cost); })];
  });
  console.log(`\n**${rival}**\n\n${table(['', ...titles], lines)}`);
}
