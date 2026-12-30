// node --test computer.test.mjs : what the report says about the computer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partsOf, withParts } from './computer.mjs';

const FOUND = {
  cpu: 'Some CPU ', cores: 8, threads: 16, cache_kb: 16384, memory: [{ gb: 16, type: 26, speed: 2933 }, { gb: 16, type: 26, speed: 2933 }],
  system: 'Microsoft Windows 11 Pro', release: '26H2', build: '26300.10251', antivirus: true,
  power: '電源設定の GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (高パフォーマンス)',
};

test('the parts are named in English whatever language Windows speaks', () => {
  assert.deepEqual(partsOf(FOUND), {
    Processor: 'Some CPU, 8 cores, 16 threads, 16 MB of L3 cache', Memory: '2 × 16 GB DDR4 at 2933 MT/s',
    System: 'Microsoft Windows 11 Pro 26H2, build 26300.10251', 'Power plan': 'High performance', 'Real-time protection of Microsoft Defender': 'on',
  });
});

test('a protection that Windows says nothing about is unknown, not off', () => {
  const said = [true, false, null].map((antivirus) => partsOf({ ...FOUND, antivirus })['Real-time protection of Microsoft Defender']);
  assert.deepEqual(said, ['on', 'off', 'unknown']);
});

test('memory modules of two kinds are both named', () => {
  const memory = [...FOUND.memory, { gb: 8, type: 34, speed: 4800 }];
  assert.equal(partsOf({ ...FOUND, memory }).Memory, '2 × 16 GB DDR4 at 2933 MT/s, 1 × 8 GB DDR5 at 4800 MT/s');
});

test('only a computer that has changed gets a new entry', () => {
  const first = withParts([], partsOf(FOUND), '2026-12-29');
  assert.deepEqual(withParts(first, partsOf(FOUND), '2026-12-31'), first);
  const updated = withParts(first, partsOf({ ...FOUND, build: '26300.10300' }), '2027-01-13');
  assert.deepEqual(updated.map(({ since }) => since), ['2026-12-29', '2027-01-13']);
});
