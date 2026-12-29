// Writes the charts, docs/performance.md and the part of the README between its two marks, all from the histories.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './build.mjs';
import { drawLibrary, drawOverview, effectsOf, figure, THEMES } from './draw.mjs';
import { readHistory, storyOf } from './history.mjs';
import { LIBRARIES } from './libraries.mjs';

const CHARTS = 'docs/benchmark/charts';
const [START, END] = ['<!-- performance: written by tools/bench/track.mjs -->', '<!-- end of performance -->'];

const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true }); fs.writeFileSync(path.join(ROOT, file), text); };
const picture = (folder, name, words) => `<picture><source media="(prefers-color-scheme: dark)" srcset="${folder}/${name}-dark.svg"><img alt="${words}" src="${folder}/${name}-light.svg"></picture>`;
const range = (value) => (!value ? '' : value[0] === value[2] ? figure(value[1]) : `${figure(value[1])} (${figure(value[0])} to ${figure(value[2])})`);
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map((_, i) => (i ? '---:' : '---')).join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');

/** Our newest numbers in percent of the best rival's. */
function compared({ metrics }, { points, rivals }) {
  return metrics.flatMap(({ key, title, unit }) => {
    const ours = points.findLast((point) => point.values[key])?.values[key][1];
    const [rival, theirs] = [...rivals].filter(([, values]) => values[key]).map(([name, values]) => [name, values[key][1]]).sort((a, b) => a[1] - b[1])[0] ?? [];
    if (ours === undefined || !rival) return [];
    const short = unit.split(' ')[0];
    return [{ label: title, percent: (ours / theirs) * 100, rival, ours: figure(ours), theirs: `${figure(theirs)} ${short}` }];
  });
}

function section(name, { title, about, metrics }, { machine, points, rivals }) {
  const heads = metrics.map((metric) => `${metric.title}, ${metric.unit}`);
  const rows = [['**aorta**', points.at(-1).values], ...rivals].map(([who, values]) => [who, ...metrics.map(({ key }) => range(values[key]))]);
  const changes = points.map((point, i) => [point.number, point.date, `[${point.commit}](../../../commit/${point.commit})`, point.change.replaceAll('|', '\\|'), effectsOf(point, points[i - 1]).join(', ')]);
  return `## ${title}

${about}

${picture('benchmark/charts', name, `${title}: our numbers after each change, next to other implementations`)}

The median of all trials, with the lowest and the highest in brackets. Measured on ${machine}.

${table(['', ...heads], rows)}

<details><summary>The changes</summary>

An effect is named where no trial after the change was as low, or as high, as any trial before it. A commit that comes twice was measured again in a later session, to compare the next change with it.

${table(['', 'Date', 'Commit', 'Change', 'Effect'], changes)}

</details>
`;
}

export function writePages() {
  const known = Object.entries(LIBRARIES).filter(([name]) => readHistory(name).length).map(([name, library]) => ({ name, library, story: storyOf(name) }));
  for (const theme of Object.keys(THEMES)) {
    for (const { name, library, story } of known) write(`${CHARTS}/${name}-${theme}.svg`, drawLibrary(library, story, theme));
    write(`${CHARTS}/overview-${theme}.svg`, drawOverview(known.map(({ library, story }) => ({ title: library.title, rows: compared(library, story) })).filter((group) => group.rows.length), theme));
  }
  const overview = 'aorta in percent of the best other implementation, for each library and measure';
  write('docs/performance.md', `# How fast each library is, and how it got there

This page is written by \`node tools/bench/track.mjs\` from [the histories](benchmark/history). Don't edit it by hand. [How it is measured](benchmark/tracking.md) says what the numbers mean and how to add to them.

${picture('benchmark/charts', 'overview', overview)}

${known.map(({ name, library, story }) => section(name, library, story)).join('\n')}`);
  const readme = path.join(ROOT, 'README.md');
  const text = fs.readFileSync(readme, 'utf8');
  const [from, to] = [text.indexOf(START), text.indexOf(END)];
  if (from < 0 || to < from) throw new Error('the README has lost the marks around its part on performance');
  const charts = known.map(({ name, library }) => `<details><summary>${library.title}</summary>\n\n${picture(CHARTS, name, `${library.title}: our numbers after each change, next to other implementations`)}\n\n</details>`);
  fs.writeFileSync(readme, `${text.slice(0, from)}${START}\n${picture(CHARTS, 'overview', overview)}\n\nEach chart below shows what every change did to our numbers.\n\n${charts.join('\n')}\n${text.slice(to)}`);
}
