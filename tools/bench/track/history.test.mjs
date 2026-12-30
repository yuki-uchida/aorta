// node --test history.test.mjs : which sessions may stand next to the earlier ones.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slowdowns } from './history.mjs';

const METRICS = [{ key: 'cpu', title: 'CPU', unit: 'µs of CPU' }, { key: 'delay', title: 'Delay', unit: 'ms' }, { key: 'size', title: 'Size', unit: 'MB' }];
const row = (rival, cpu, more) => ({ machine: 'm', rival, version: '1', values: { cpu: [cpu, cpu, cpu, 5], size: [1, 1, 1, 1] }, ...more });
const session = (...costs) => costs.map((cpu, i) => row(`r${i}`, cpu));

test('a session in which the same programs cost much more is noticed, with what cost more', () => {
  assert.deepEqual(slowdowns(session(10, 20, 30), session(14, 28, 42), METRICS), ['CPU: 1.40 times', 'all together: 1.40 times']);
});

test('one program that got slower, a little noise and a faster computer are no reason to refuse a session', () => {
  for (const now of [session(20, 20, 30), session(11, 22, 33), session(5, 10, 15)]) {
    assert.deepEqual(slowdowns(session(10, 20, 30), now, METRICS), []);
  }
});

test('only the same version on the same computer is compared, with its latest numbers', () => {
  const before = session(10, 20, 30);
  for (const more of [{ version: '2' }, { machine: 'n' }]) {
    assert.deepEqual(slowdowns(before, session(20, 40, 60).map((one) => ({ ...one, ...more })), METRICS), []);
  }
  assert.deepEqual(slowdowns([...before, ...session(20, 40, 60)], session(20, 40, 60), METRICS), []);
});

test('two programs are too few to blame the computer', () => {
  assert.deepEqual(slowdowns(session(10, 20), session(20, 40), METRICS), []);
});

test('a number that was zero last time says nothing', () => {
  assert.deepEqual(slowdowns(session(0, 0, 0), session(1, 1, 1), METRICS), []);
});

test('programs that take more room are no sign of a busy computer', () => {
  const larger = session(10, 20, 30).map((one) => ({ ...one, values: { ...one.values, size: [2, 2, 2, 1] } }));
  assert.deepEqual(slowdowns(session(10, 20, 30), larger, METRICS), []);
});

test('programs that do different work are judged together when each work has too few of them', () => {
  const delayed = (times) => ({ ...row('d', 0), values: { delay: [times, times, times, 5] } });
  assert.deepEqual(slowdowns([...session(10, 20), delayed(1)], [...session(20, 40), delayed(2)], METRICS), ['all together: 2.00 times']);
});

test('a program with many versions has one vote among the others', () => {
  const versions = (ms) => ['1', '2', '3', '4'].map((version) => row('many', ms, { version }));
  const others = [row('x', 1), row('y', 1)];
  assert.deepEqual(slowdowns([...versions(1), ...others], [...versions(2), ...others], METRICS), []);
  const commits = (ms) => ['c1', 'c2', 'c3', 'c4'].map((commit) => row(undefined, ms, { version: undefined, commit }));
  assert.deepEqual(slowdowns([...commits(1), ...others], [...commits(2), ...others], METRICS), []);
});

test('a program that does many kinds of work has one vote among the others', () => {
  const works = ['a', 'b', 'c', 'd'].map((key) => ({ key, title: key, unit: 'ms' }));
  const many = (ms) => ({ ...row('many', 0), values: Object.fromEntries(works.map(({ key }) => [key, [ms, ms, ms, 5]])) });
  const few = ['x', 'y'].map((rival) => ({ ...row(rival, 0), values: { a: [1, 1, 1, 5] } }));
  assert.deepEqual(slowdowns([many(1), ...few], [many(2), ...few], works), []);
});
