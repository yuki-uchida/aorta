// node --test metered.test.mjs : which trials may become one session, and which of them count.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.BENCH_PATIENCE_S = '0';
const { rounds } = await import('./metered.mjs');
const { checkSession, counted, dropHalfLine, readTrials } = await import('./work.mjs');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'metered-'));
after(() => fs.rmSync(folder, { recursive: true }));

const begin = (server) => ({ server, build: 'b1', work: 'w', calls: 100, seconds: 1, measured_by: 'm' });
const quiet = async (row) => ({ ...row, us: 1, other_cores: 0 });
const done = (more) => ({ ...begin('a'), wanted: 3, us: 1, other_cores: 0, ...more });
const linesOf = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');

/** Goes on with a file that holds `text`, and returns its trials after that. */
async function goOn({ text = '', count = 3, names = ['a'], from = begin, trial = quiet, summary = () => [] }) {
  const file = path.join(folder, `${Math.random()}.jsonl`);
  fs.writeFileSync(file, text);
  try {
    await rounds(file, count, names, from, trial, summary);
  } catch (error) {
    error.left = fs.readFileSync(file, 'utf8');
    throw error;
  }
  return readTrials(file);
}

test('everyone gets the trials that were asked for, and those that are there count', async () => {
  const rows = await goOn({ text: linesOf([done()]), names: ['a', 'b'] });
  assert.deepEqual(['a', 'b'].map((name) => rows.filter((row) => row.server === name).length), [3, 3]);
});

test('a run goes on only with the same program, work, settings and load', async () => {
  const text = linesOf([done(), done(), done({ failed: 'x' })]);
  for (const other of [{ build: 'b2' }, { build: 'b2', work: 'v' }, { calls: 50 }, { seconds: 2 }, { measured_by: 'n' }, { loaders: 2 }]) {
    await assert.rejects(goOn({ text, from: (name) => ({ ...begin(name), ...other }) }), (error) => error.left === text);
  }
});

test('a program that is built again during a run ends it, and the trial that it may have changed is not kept', async () => {
  let build = 'b1';
  const from = (name) => ({ ...begin(name), build });
  const trial = async (row) => { if (row.round === 1) build = 'b2'; return quiet(row); };
  await assert.rejects(goOn({ from, trial }), (error) => error.left.trim().split('\n').length === 1);
});

test('a program that is another one only while a trial begins ends the run, too', async () => {
  let build = 'b1';
  const from = (name) => ({ ...begin(name), build });
  const trial = async (row) => { build = 'b1'; return quiet(row); };
  const summary = () => { build = 'b2'; return []; };
  await assert.rejects(goOn({ from, trial, summary }), (error) => error.left.trim().split('\n').length === 1);
});

test('trials that do not say how many programs gave the work go only with their like', () => {
  assert.doesNotThrow(() => checkSession([done(), done()]));
  for (const loaders of [1, 2]) assert.throws(() => checkSession([done(), done({ loaders })]));
});

test('a trial without all its numbers fails, a new one and an old one', async () => {
  for (const wrong of [{ us: NaN }, { us: null }, { other_cores: null }, { other_cores: undefined }]) {
    const rows = await goOn({ count: 1, trial: async (row) => ({ ...(await quiet(row)), ...wrong }) });
    assert.equal(rows.length, 3);
    assert.ok(rows.every((row) => row.failed));
  }
  const rows = await goOn({ count: 1, text: linesOf([done({ other_cores: null })]) });
  assert.deepEqual(rows.map((row) => Boolean(row.failed)), [true, false]);
});

test('a line that was cut off when a run was stopped is dropped, and no other', async () => {
  const text = linesOf([done({ us: 7 }), done()]);
  for (const cut of [1, 9, linesOf([done()]).length - 1]) {
    const rows = await goOn({ text: text.slice(0, -cut) });
    assert.deepEqual(rows.map((row) => row.us), [7, 1, 1]);
  }
  await assert.rejects(goOn({ text: `{"server"\n${text}` }));
});

test('as many trials count as were wanted, those with the least disturbance', () => {
  const rows = [9, 0, 2, 1, 8].map((other_cores) => done({ us: other_cores, other_cores }));
  assert.deepEqual(counted(rows).map((row) => row.us), [0, 1, 2]);
  assert.equal(counted(rows.map(({ wanted, ...row }) => row)).length, 5);
});

test('a benchmark that goes through its works in rounds says how many it wants in the end', async () => {
  const from = (name) => ({ ...begin(name), wanted: 3 });
  const rows = await goOn({ count: 1, from, trial: async (row) => ({ ...(await quiet(row)), other_cores: 99 }) });
  assert.deepEqual(rows.map((row) => row.wanted), [3, 3, 3]);
});

test('a contestant that never does its work gets three times the trials and no more', async () => {
  const rows = await goOn({ trial: async (row) => ({ ...row, failed: 'x' }) });
  assert.equal(rows.length, 9);
});

test('a line that was cut off while it was written goes away, and the whole ones stay', () => {
  const file = path.join(folder, 'half.jsonl');
  for (const [text, whole] of [['{"a":1}\n{"a":', '{"a":1}\n'], ['{"a":1}\n', '{"a":1}\n'], ['{"a"', ''], ['', '']]) {
    fs.writeFileSync(file, text);
    dropHalfLine(file);
    assert.equal(fs.readFileSync(file, 'utf8'), whole);
  }
});
