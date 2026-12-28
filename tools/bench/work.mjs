// Where the things are that this repository does not hold: the other frameworks, the recordings and the builds.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORK = path.resolve(process.env.BENCH_WORK ?? path.join(HERE, 'work'));
export const inWork = (...parts) => path.join(WORK, ...parts);
export const python = (framework) => inWork(framework, '.venv/Scripts/python.exe');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const half = sorted.length / 2;
  return sorted.length ? (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2 : null;
};
