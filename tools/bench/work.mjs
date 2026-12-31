// Where the things are that this repository does not hold: the other frameworks, the recordings and the builds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORK = path.resolve(process.env.BENCH_WORK ?? path.join(HERE, 'work'));
export const inWork = (...parts) => path.join(WORK, ...parts);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Of the trials of one contestant with one kind of work, those that count: as many as were `wanted`, usually five, that
 * did their work and that other programs disturbed least. So nobody looks slow for having had its turn at a bad time.
 */
export const counted = (trials) => trials.filter((row) => !row.failed).sort((a, b) => a.other_cores - b.other_cores)
  .slice(0, Math.max(...trials.map((row) => row.wanted ?? 5)));

export function readRows(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
/** Takes away the last line of `file` if it was cut off while it was written, so that more can be added. */
export function dropHalfLine(file) {
  const bytes = fs.readFileSync(file);
  fs.truncateSync(file, bytes.lastIndexOf('\n') + 1);
}
export const nameOf = (row) => row.echo ?? row.server;

/** Why the numbers of a trial can't be used, if they can't. JSON has no word for NaN and writes `null`. */
export const gapIn = (row) => {
  const gap = Object.keys(row).find((key) => row[key] === null || (typeof row[key] === 'number' && !Number.isFinite(row[key])));
  return gap && `no number for ${gap}`;
};
/** The trials in `file`. One without all its numbers has `failed`. */
export const readTrials = (file) => readRows(file).map((row) => ({ ...row, failed: row.failed ?? gapIn(row) }));

/** Refuses trials that can't be one session: a program that changed on the way, or work that wasn't the same for all. */
export function checkSession(rows) {
  for (const [name, own] of Map.groupBy(rows, nameOf)) {
    if (new Set(own.map((row) => row.build)).size > 1) throw new Error(`the trials of ${name} are from more than one build`);
  }
  for (const [work, all] of Map.groupBy(rows, (row) => row.work)) {
    const settings = new Set(all.map((row) => `${row.calls ?? row.allocations} at a time for ${row.seconds} s from ${row.loaders ?? 'an unknown number of'} load programs, given and measured by ${row.measured_by}`));
    if (settings.size > 1) throw new Error(`not all trials of ${work} had the same work: ${[...settings].join(', ')}`);
  }
}

export const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const half = sorted.length / 2;
  return sorted.length ? (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2 : null;
};
