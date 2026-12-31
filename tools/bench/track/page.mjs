// Writes the charts, docs/performance.md and the part of the README between its two marks, all from the histories.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './build.mjs';
import { readComputers } from './computer.mjs';
import { drawLibrary, drawOverview, drawVersions, effectsOf, figure, THEMES } from './draw.mjs';
import { readHistory, storyOf } from './history.mjs';
import { LIBRARIES } from './libraries.mjs';

const CHARTS = 'docs/benchmark/charts';
const [START, END] = ['<!-- performance: written by tools/bench/track.mjs -->', '<!-- end of performance -->'];

const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true }); fs.writeFileSync(path.join(ROOT, file), text); };
const picture = (folder, name, words) => `<picture><source media="(prefers-color-scheme: dark)" srcset="${folder}/${name}-dark.svg"><img alt="${words}" src="${folder}/${name}-light.svg"></picture>`;
const range = (value) => (!value ? '' : value[0] === value[2] ? figure(value[1]) : `${figure(value[1])} (${figure(value[0])} to ${figure(value[2])})`);
const cell = (text) => text.replaceAll('|', '\\|');
/** `align` is that of all columns but the first. */
const table = (head, rows, align = '---') => [`| ${head.join(' | ')} |`, `| ${head.map((_, i) => (i ? align : '---')).join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');

/** Our newest numbers in percent of the best rival's, and whether the trials of the two lie apart. */
function compared({ metrics }, { points, rivals }) {
  return metrics.filter(({ chart }) => chart !== false).flatMap(({ key, title, unit }) => {
    const ours = points.findLast((point) => point.values[key])?.values[key];
    const best = rivals.filter(({ values }) => values[key]?.[1] > 0).sort((a, b) => a.values[key][1] - b.values[key][1])[0];
    if (ours === undefined || !best) return [];
    const theirs = best.values[key];
    const apart = ours[2] < theirs[0] || theirs[2] < ours[0];
    return [{ label: title, percent: (ours[1] / theirs[1]) * 100, apart, rival: best.name, ours: figure(ours[1]), theirs: `${figure(theirs[1])} ${unit.split(' ')[0]}` }];
  });
}

/** A commit that a later session measured again is no new change. */
function changesOf(points) {
  return points.flatMap((point, i) => (points.findIndex(({ number }) => number === point.number) < i ? [] : [[point.number, point.date, `[${point.commit}](../../../commit/${point.commit})`, cell([point.change, ...point.also].join('<br>')), effectsOf(point, points[i - 1]).join(', ')]]));
}

function versionsOf(rivals) {
  return rivals.flatMap(({ name, versions }) => versions.map(({ version, date, notes, source, now, before }) => [
    `${name} ${version}`, date, now ? effectsOf(now, before).join(', ') || 'none beyond the noise' : '',
    [cell(notes ?? ''), source ? `[source](${source})` : ''].filter(Boolean).join(' '),
  ]));
}

function section(name, { title, about, metrics, attempts }, { machine, points, rivals }) {
  const heads = metrics.map((metric) => `${metric.title}, ${metric.unit}`);
  const newest = rivals.map((rival) => [`${rival.name} ${rival.versions.at(-1).version}`, ...metrics.map(({ key }) => range(rival.values[key]))]);
  return `## ${title}

${about}

${picture('benchmark/charts', name, `${title}: our numbers after each change, next to other implementations`)}

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [${machine}](#the-computer).

${table(['', ...heads], [['**aortum**', ...metrics.map(({ key }) => range(points.at(-1).values[key]))], ...newest], '---:')}

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A number that comes twice in the chart was measured again in a later session, to compare the next change or new versions of the others with it.${attempts ? ` [What we tried and dropped](${attempts}) has the rest.` : ''}

${table(['', 'Date', 'Commit', 'Change', 'Effect'], changesOf(points))}

</details>

### The others, version by version

${picture('benchmark/charts', `${name}-versions`, `${title}: the measured versions of every other implementation`)}

${table(['', 'Written in', 'License', 'Newest measured', 'Released'], rivals.map((rival) => [`[${rival.name}](${rival.site})`, rival.language, rival.license, rival.versions.at(-1).version, rival.versions.at(-1).date]))}

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

${table(['', 'Released', 'Effect against the version before', 'Changelog'], versionsOf(rivals))}

</details>
`;
}

/** One column for each time that a part changed. */
function computersOf(machines) {
  const computers = readComputers();
  return machines.filter((machine) => computers[machine]).map((machine) => {
    const entries = computers[machine];
    const parts = Object.keys(entries.at(-1)).filter((part) => part !== 'since');
    return table(['', ...entries.map(({ since }) => `Since ${since}`)], parts.map((part) => [part, ...entries.map((entry) => cell(entry[part] ?? ''))]));
  }).join('\n\n');
}

export function writePages() {
  const known = Object.entries(LIBRARIES).filter(([name]) => readHistory(name).length).map(([name, library]) => ({ name, library, story: storyOf(name) }));
  for (const theme of Object.keys(THEMES)) {
    for (const { name, library, story } of known) {
      write(`${CHARTS}/${name}-${theme}.svg`, drawLibrary(library, story, theme));
      write(`${CHARTS}/${name}-versions-${theme}.svg`, drawVersions(library, story, theme));
    }
    write(`${CHARTS}/overview-${theme}.svg`, drawOverview(known.map(({ library, story }) => ({ title: library.title, rows: compared(library, story) })).filter((group) => group.rows.length), theme));
  }
  const overview = 'aortum in percent of the best other implementation, for each library and measure';
  write('docs/performance.md', `# How fast each library is, how it got there, and how the others develop

This page is written by \`node tools/bench/track.mjs\` from [the histories](benchmark/history). Don't edit it by hand. [How it is measured](benchmark/tracking.md) says what the numbers mean and how to add to them.

aortum is an experiment in a young language, and nobody has audited its cryptography. If you are looking for a library for a commercial product, read this page as a comparison of the others: each part has their languages, licenses and releases, and shows whether new versions got cheaper.

${picture('benchmark/charts', 'overview', overview)}

## The computer

All numbers of a chart are from one computer. Each session notes what it is made of, and a change gets a column of its own. A program on another processor or system, such as Linux, may do better or worse against the others.

${computersOf([...new Set(known.map(({ story }) => story.machine))])}

${known.map(({ name, library, story }) => section(name, library, story)).join('\n')}`);
  const readme = path.join(ROOT, 'README.md');
  const text = fs.readFileSync(readme, 'utf8');
  const [from, to] = [text.indexOf(START), text.indexOf(END)];
  if (from < 0 || to < from) throw new Error('the README has lost the marks around its part on performance');
  const charts = known.map(({ name, library: { title } }) => `<details><summary>${title}</summary>

${picture(CHARTS, name, `${title}: our numbers after each change, next to other implementations`)}

${picture(CHARTS, `${name}-versions`, `${title}: the measured versions of every other implementation`)}

</details>`);
  fs.writeFileSync(readme, `${text.slice(0, from)}${START}\n${picture(CHARTS, 'overview', overview)}\n\nFor each library, one chart shows what every change did to our numbers, and one shows the versions of the others.\n\n${charts.join('\n')}\n${text.slice(to)}`);
}
