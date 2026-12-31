// Draws the history of a library as an SVG, once for a light and once for a dark page: a panel for each metric with our
// line over the changes and the nearest rivals as dashed lines, and the list of the changes below. A second one shows the
// versions of every rival.
export const THEMES = {
  light: { surface: '#ffffff', ink: '#191919', soft: '#666666', grid: '#e7e7e7', axis: '#c2c2c2', ours: '#257de0', behind: '#f47230' },
  dark: { surface: '#191919', ink: '#efefef', soft: '#9c9c9c', grid: '#303030', axis: '#474747', ours: '#338ced', behind: '#e76624' },
};
const WIDTH = 880;
const PAD = 20;
const FONT = 'system-ui, -apple-system, \'Segoe UI\', sans-serif';
const PANEL = { width: 408, height: 206, left: 34, right: 128, top: 46, bottom: 24 };
const MOST_RIVALS = 3;
const LINE = 18;

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const figure = (x) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
const n = (x) => Number(x.toFixed(1));

const text = (x, y, content, fill, { size = 12, weight = 400, anchor = 'start', more = '' } = {}) =>
  `<text x="${n(x)}" y="${n(y)}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" ${more}>${escape(content)}</text>`;
const line = (x1, y1, x2, y2, stroke, width = 1, more = '') =>
  `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${stroke}" stroke-width="${width}" ${more}/>`;

/** Round numbers from 0 up to `top`. */
function ticksTo(top) {
  const raw = top / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * power).find((x) => x >= raw);
  return Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}

/** Moves labels that would touch apart, and keeps their order. */
function spread(labels, top, bottom) {
  const sorted = labels.sort((a, b) => a.y - b.y).map((label) => ({ ...label, at: label.y }));
  for (let i = 1; i < sorted.length; i++) sorted[i].at = Math.max(sorted[i].at, sorted[i - 1].at + 15);
  for (let i = sorted.length - 1; i >= 0; i--) sorted[i].at = Math.min(sorted[i].at, i === sorted.length - 1 ? bottom : sorted[i + 1].at - 15);
  return sorted.map((label) => ({ ...label, at: Math.max(label.at, top) }));
}

function panel(x, y, metric, points, rivals, c) {
  const { width, height, left, right, top, bottom } = PANEL;
  const [x0, x1, y0, y1] = [x + left, x + width - right, y + height - bottom, y + top];
  const own = points.map((point) => point.values[metric.key]);
  const highest = Math.max(...own.filter(Boolean).map((value) => value[2]));
  const others = rivals.filter(({ values }) => values[metric.key]).map(({ name, values }) => ({ name, value: values[metric.key][1] })).sort((a, b) => a.value - b.value);
  const near = others.slice(0, MOST_RIVALS).filter((one) => one.value <= 3 * Math.max(highest, others[0].value));
  const scale = Math.max(highest, ...near.map((one) => one.value)) * 1.06;
  const yOf = (value) => y0 - (value / scale) * (y0 - y1);
  const steps = points.map((point, i) => (i && points[i - 1].session !== point.session ? 1.6 : 1));
  const sum = steps.slice(1).reduce((a, b) => a + b, 0);
  let gone = 0;
  const xs = points.map((_, i) => { if (i) gone += steps[i]; return sum ? x0 + 12 + (gone / sum) * (x1 - x0 - 24) : (x0 + x1) / 2; });

  const parts = [text(x, y + 14, metric.title, c.ink, { size: 13, weight: 600 }), text(x, y + 30, `${metric.unit}, less is better`, c.soft, { size: 11 })];
  for (const tick of ticksTo(scale)) {
    parts.push(line(x0, yOf(tick), x1, yOf(tick), tick ? c.grid : c.axis), text(x0 - 6, yOf(tick) + 4, tick, c.soft, { size: 11, anchor: 'end' }));
  }
  for (const one of near) parts.push(line(x0, yOf(one.value), x1, yOf(one.value), c.soft, 1.5, 'stroke-dasharray="6 4"'));
  const there = points.map((point, i) => ({ point, value: own[i], x: xs[i] })).filter((one) => one.value);
  for (const [, run] of Map.groupBy(there, (one) => one.point.session)) {
    parts.push(`<polyline points="${run.map((one) => `${n(one.x)},${n(yOf(one.value[1]))}`).join(' ')}" fill="none" stroke="${c.ours}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  for (const { point, value, x: at } of there) {
    if (value[2] > value[0]) parts.push(line(at, yOf(value[0]), at, yOf(value[2]), c.ours, 1.5, 'opacity="0.45"'));
    parts.push(`<circle cx="${n(at)}" cy="${n(yOf(value[1]))}" r="4" fill="${c.ours}" stroke="${c.surface}" stroke-width="2"/>`);
    parts.push(text(at, y0 + 16, point.number, c.soft, { size: 10, anchor: 'middle' }));
  }
  const last = there.at(-1);
  const labels = spread([
    ...near.map((one) => ({ y: yOf(one.value), words: `${one.name} ${figure(one.value)}`, fill: c.soft, weight: 400 })),
    { y: yOf(last.value[1]), words: `aortum ${figure(last.value[1])}`, fill: c.ink, weight: 600, dot: true },
  ], y1, y0);
  for (const label of labels) {
    parts.push(line(x1 + 2, label.y, x1 + 12, label.at, c.axis));
    if (label.dot) parts.push(`<circle cx="${n(x1 + 18)}" cy="${n(label.at)}" r="4" fill="${c.ours}"/>`);
    parts.push(text(x1 + (label.dot ? 26 : 16), label.at + 4, label.words, label.fill, { weight: label.weight }));
  }
  return parts.join('');
}

/** What a change did to the numbers, where the trials before and after don't overlap. */
export function effectsOf(point, before) {
  if (!before || before.session !== point.session) return [];
  return Object.entries(point.values).flatMap(([key, now]) => {
    const then = before.values[key];
    if (!then || (now[0] <= then[2] && then[0] <= now[2])) return [];
    const percent = Math.round((now[1] / then[1] - 1) * 100);
    return percent ? [`${key.replaceAll("_", " ")} ${percent > 0 ? '+' : '−'}${Math.abs(percent)} %`] : [];
  });
}

const page = (height, title, body, c) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${n(height)}" width="${WIDTH}" height="${n(height)}" role="img" font-family="${FONT}"><title>${escape(title)}</title>`
  + `<rect width="${WIDTH}" height="${n(height)}" rx="8" fill="${c.surface}"/>${body}</svg>\n`;

/** What fits on a line of the list of changes. If a change and its effects have more, the effects get their own line. */
const MOST_LETTERS = 130;

/** `story` is what `storyOf` of history.mjs gives. */
export function drawLibrary({ title, metrics }, { points, rivals }, theme) {
  const c = THEMES[theme];
  const shown = metrics.filter(({ key, chart }) => chart !== false && points.some((point) => point.values[key]?.[2] > 0));
  const parts = [text(PAD, 32, title, c.ink, { size: 17, weight: 600 }), text(PAD, 52, 'Our line over the changes listed below. A thin upright line spans all trials. Dashed: the nearest of the others.', c.soft)];
  let y = 74;
  shown.forEach((metric, i) => parts.push(panel(PAD + (i % 2) * (PANEL.width + 24), y + Math.floor(i / 2) * (PANEL.height + 16), metric, points, rivals, c)));
  y += Math.ceil(shown.length / 2) * (PANEL.height + 16) + 14;
  const seen = new Set();
  points.forEach((point, i) => {
    if (seen.has(point.number)) return;
    seen.add(point.number);
    const change = i ? `${point.change}${point.also.length ? `, and ${point.also.length} more` : ''}` : `Before: ${point.change}`;
    const effects = effectsOf(point, points[i - 1]).slice(0, 3).join(', ');
    parts.push(text(PAD + 16, y, point.number, c.soft, { anchor: 'end' }), text(PAD + 28, y, change, c.ink));
    if (change.length + effects.length > MOST_LETTERS) y += LINE;
    parts.push(text(WIDTH - PAD, y, effects, c.soft, { anchor: 'end' }));
    y += LINE;
  });
  return page(y + 4, `${title}: our numbers after each change, next to other implementations`, parts.join(''), c);
}

/**
 * Round numbers between `low` and `high` for a scale on which each doubling takes the same room, the roundest first and
 * none so close to another that their labels, at `xOf`, would touch.
 */
function doublings(low, high, xOf) {
  const ticks = [];
  for (const steps of [[1], [2, 5], [1.5, 3, 7]]) {
    for (let power = 10 ** Math.floor(Math.log10(low)); power <= high; power *= 10) {
      for (const tick of steps.map((x) => Number((x * power).toPrecision(3)))) {
        if (tick >= low && tick <= high && ticks.every((other) => Math.abs(xOf(tick) - xOf(other)) >= 34)) ticks.push(tick);
      }
    }
  }
  return ticks;
}

/** The scale is logarithmic, so a number that isn't above zero has no place on it. */
function versionsPanel(x, y, { key, title, unit }, points, rivals, c) {
  const ours = points.findLast((point) => point.values[key]?.[1] > 0).values[key][1];
  const rows = [
    { label: 'aortum', dots: [ours], fill: c.ours },
    ...rivals.map(({ name, versions }) => versions.filter(({ values }) => values[key]?.[1] > 0).map(({ version, values }) => ({ name, version, value: values[key][1] })))
      .filter((versions) => versions.length)
      .map((versions) => ({ label: `${versions[0].name} ${versions.at(-1).version}`, dots: versions.map((one) => one.value), fill: c.soft }))
      .sort((a, b) => a.dots.at(-1) - b.dots.at(-1)),
  ];
  const all = rows.flatMap((row) => row.dots);
  const [low, high] = [Math.min(...all) / 1.15, Math.max(...all) * 1.15];
  const [x0, x1] = [x + 160, x + PANEL.width - 48];
  const xOf = (value) => x0 + (Math.log(value / low) / Math.log(high / low)) * (x1 - x0);
  const bottom = y + 46 + rows.length * 20;
  const parts = [text(x, y + 14, title, c.ink, { size: 13, weight: 600 }), text(x, y + 30, `${unit}, less is better`, c.soft, { size: 11 })];
  for (const tick of doublings(low, high, xOf)) parts.push(line(xOf(tick), y + 40, xOf(tick), bottom, c.grid), text(xOf(tick), bottom + 14, tick, c.soft, { size: 10, anchor: 'middle' }));
  rows.forEach(({ label, dots, fill }, i) => {
    const at = y + 54 + i * 20;
    parts.push(text(x0 - 10, at + 4, label, i ? c.soft : c.ink, { size: 11, weight: i ? 400 : 600, anchor: 'end' }));
    if (dots.length > 1) parts.push(line(xOf(Math.min(...dots)), at, xOf(Math.max(...dots)), at, c.axis, 2));
    dots.slice(0, -1).forEach((value) => parts.push(`<circle cx="${n(xOf(value))}" cy="${n(at)}" r="3.5" fill="${c.surface}" stroke="${fill}" stroke-width="1.5"/>`));
    parts.push(`<circle cx="${n(xOf(dots.at(-1)))}" cy="${n(at)}" r="4.5" fill="${fill}"/>`);
    parts.push(text(x + PANEL.width, at + 4, figure(dots.at(-1)), i ? c.soft : c.ink, { size: 11, weight: i ? 400 : 600, anchor: 'end' }));
  });
  return { body: parts.join(''), height: bottom + 22 - y };
}

/** Every rival with all its versions that were measured, for each metric. */
export function drawVersions({ title, metrics }, { points, rivals }, theme) {
  const c = THEMES[theme];
  const shown = metrics.filter(({ key, chart }) => chart !== false && points.some((point) => point.values[key]?.[1] > 0) && rivals.some(({ values }) => values[key]?.[1] > 0));
  const parts = [
    text(PAD, 32, `${title}, the others version by version`, c.ink, { size: 17, weight: 600 }),
    text(PAD, 52, 'A full dot is the newest version, a hollow one is an older one. Each doubling takes the same room.', c.soft),
  ];
  let y = 74;
  for (let i = 0; i < shown.length; i += 2) {
    const row = shown.slice(i, i + 2).map((metric, k) => versionsPanel(PAD + k * (PANEL.width + 24), y, metric, points, rivals, c));
    parts.push(...row.map(({ body }) => body));
    y += Math.max(...row.map(({ height }) => height)) + 16;
  }
  return page(y, `${title}: the measured versions of every other implementation`, parts.join(''), c);
}

/** One bar for each metric of each library: ours in percent of the best of the others. */
export function drawOverview(groups, theme) {
  const c = THEMES[theme];
  const [left, right, most] = [270, 210, 200];
  const xOf = (percent) => left + (Math.min(percent, most) / most) * (WIDTH - left - right);
  const parts = [
    text(PAD, 32, 'aortum next to the best of the others', c.ink, { size: 17, weight: 600 }),
    text(PAD, 52, `Each number in percent of the best other implementation of its row. Less is better. A cut bar goes on past ${most} %.`, c.soft),
  ];
  [[c.ours, 'less than the best of the others'], [c.axis, 'too close to tell apart'], [c.behind, 'more']].forEach(([fill, words], i) => {
    parts.push(`<rect x="${PAD + i * 210}" y="64" width="10" height="10" rx="2" fill="${fill}"/>`, text(PAD + 16 + i * 210, 73, words, c.soft));
  });
  const top = 92;
  let y = top;
  const bars = [];
  for (const { title, rows } of groups) {
    bars.push(text(PAD, y + 14, title, c.ink, { size: 13, weight: 600 }));
    y += 24;
    for (const { label, percent, apart, rival, ours, theirs } of rows) {
      const end = xOf(percent);
      bars.push(
        text(left - 10, y + 12, label, c.soft, { anchor: 'end' }),
        `<path d="M${left} ${y + 2}H${n(end - 4)}a4 4 0 0 1 4 4v6a4 4 0 0 1 -4 4H${left}z" fill="${!apart ? c.axis : percent > 100 ? c.behind : c.ours}"/>`,
        // Past the end of the scale the number goes into the bar, or it would run into the words on the right.
        percent > most
          ? text(end - 8, y + 13, `${Math.round(percent)} %`, c.surface, { weight: 600, anchor: 'end' })
          : text(Math.max(end, percent > 60 && percent < 100 ? xOf(100) : 0) + 8, y + 13, `${Math.round(percent)} %`, c.ink, { weight: 600 }),
        percent > most ? `<path d="M${end - 68} ${y + 18}l5 -18M${end - 63} ${y + 18}l5 -18" stroke="${c.surface}" stroke-width="2"/>` : '',
        text(WIDTH - PAD, y + 13, `${ours} against ${theirs}, ${rival}`, c.soft, { size: 11, anchor: 'end' }),
      );
      y += 20;
    }
    y += 8;
  }
  parts.push(line(left, top, left, y, c.axis), line(xOf(100), top + 6, xOf(100), y, c.soft, 1.5, 'stroke-dasharray="6 4"'), text(xOf(100), top, 'best of the others, 100 %', c.soft, { size: 11, anchor: 'middle' }));
  return page(y + 12, 'aortum in percent of the best other implementation, for each library and measure', parts.join('') + bars.join(''), c);
}
