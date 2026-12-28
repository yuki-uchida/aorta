// node summary.mjs FILE... : the median of every number of each contestant, with the lowest and the highest, as a Markdown table.
// It leaves out the trials that `suite.mjs` rejected, and says how many there were.
import fs from 'node:fs';
import { median } from './work.mjs';

const COLUMNS = [
  ['Start, ms', 'startup_ms', 0],
  ['Waiting, MB', 'idle_mb', 1],
  ['Waiting, CPU %', 'idle_cpu', 3],
  ['CPU % per call', 'cpu_per_call', 2],
  ['In calls, MB', 'busy_mb', 1],
  ['Peak commit, MB', 'peak_commit_mb', 1],
  ['Answer after, ms', 'late_ms', 0],
];

const rows = process.argv.slice(2).flatMap((file) => fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse));
const good = rows.filter((row) => !row.rejected);
const groups = Map.groupBy(good, (row) => row.contestant);

function cell(group, key, digits) {
  const values = group.map((row) => row[key]).filter((x) => x !== undefined && x !== null);
  if (!values.length) return '';
  const [middle, low, high] = [median(values), Math.min(...values), Math.max(...values)].map((x) => x.toFixed(digits));
  return `${middle} (${low} to ${high})`;
}

const line = (cells) => `| ${cells.join(' | ')} |`;
console.log(line(['', 'Trials', ...COLUMNS.map(([title]) => title), 'Answered']));
console.log(line(['---', ...Array(COLUMNS.length + 2).fill('---:')]));
for (const [name, group] of groups) {
  const sum = (key) => group.reduce((total, row) => total + (row[key] ?? 0), 0);
  console.log(line([name, group.length, ...COLUMNS.map(([, key, digits]) => cell(group, key, digits)), `${sum('answered')}/${sum('asked')}`]));
}
console.log(`\n${rows.length - good.length} more trials were rejected.`);
