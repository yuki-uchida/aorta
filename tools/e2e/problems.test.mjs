// The editor checks a flow in JavaScript while you type, and the server checks it again in Blood
// before it runs. This test damages flows at random and asks both, so the two can't drift apart.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { REPO_ROOT, startStudio, withApp } from './apps_helper.mjs';

const ROUNDS = 600;
const BRANCH_TESTS = ['equals', 'contains', 'exists', 'less', 'greater', 'visits'];

function loadEditor(language = 'en-US') {
  const dir = path.join(REPO_ROOT, 'lib/studio/editor/js');
  const source = ['language.js', 'flow.js', 'templates.js', 'checks.js'].map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
  return vm.runInNewContext(`${source}
    ;({ normalizeFlow, serializeFlow, localProblems, templates: [templateClinic(), templateShop(), templateReminder()] })`, { navigator: { language } });
}

function randomFrom(seed) {
  let state = seed >>> 0;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

const TEXTS = [
  '', ' ', 'x', 'exit', 'else', 'silence', 'failed', 'next', 'ok', '名前', '名前ー', 'か\u3099', 'a b', 'a.b', 'a'.repeat(64), 'a'.repeat(65),
  '😀', 'é', '²', '٣', 'x\u200b', '{{', '{{}}', '{{x}}', '{{ x }}', '{{{x}}}', '}}{{', '{{x}}{{y', 'こんにちは{{wish}}',
  '0', '1', ' 1 ', '1.', '.5', '+1', '-1e5', '1e999', '0x10', '1_000', 'NaN', 'Infinity', '\u30001', '１',
  '{}', '[1,]', '{"a":1}', '{"a":1} ', '{"a":1}x', '"{{x}}"', '{"a":{{x}}}', '01', '1 2', '\ufeff{}', '{"a":"\t"}', 'nul', '"\\x"', '"\\ud800"',
  'http://', 'http://a', 'https://a/{{x}}', 'http://{{x}}/', 'http://a{{x}}', 'http://a?{{x}}', 'HTTP://a', 'ftp://a', 'http://a\n', 'http://a\u0085b',
  'GET', 'get', 'POST', 'TRACE', 'a..b', '.a', 'a.', 'a.0.b', Array(70).fill('a').join('.'), 'toString', '__proto__', 'constructor',
];

/** Every place in the flow that holds text or a number, as [object, key]. */
function leaves(value, found = []) {
  for (const key of Object.keys(value)) {
    const inner = value[key];
    if (inner !== null && typeof inner === 'object') leaves(inner, found);
    else if (!['version', 'type', 'id', 'x', 'y', 'barge_in'].includes(key)) found.push([value, key]);
  }
  return found;
}

function lists(value, found = []) {
  for (const inner of Object.values(value)) {
    if (inner === null || typeof inner !== 'object') continue;
    if (Array.isArray(inner)) found.push(inner);
    lists(inner, found);
  }
  return found;
}

function damage(flow, random) {
  const places = leaves(flow);
  const [object, key] = places[random(places.length)];
  const list = lists(flow)[random(lists(flow).length)];
  switch (random(6)) {
    case 0:
      if (list.length > 0) list.splice(random(list.length), 1);
      break;
    case 1:
      if (list.length > 0 && list !== flow.nodes) list.push(structuredClone(list[random(list.length)]));
      break;
    case 2: {
      const edge = flow.edges[random(flow.edges.length || 1)];
      if (edge && flow.nodes.length > 0) edge.to = flow.nodes[random(flow.nodes.length)].id;
      break;
    }
    default:
      // The server can't store an unknown comparison, and the page only offers these.
      if (key === 'test') object[key] = BRANCH_TESTS[random(BRANCH_TESTS.length)];
      else object[key] = typeof object[key] === 'number' ? random(2) : TEXTS[random(TEXTS.length)];
  }
}

/** Where a problem shows. The page can't point at a node that isn't there, so those count as the flow's own. */
function placeIn(flow) {
  const ids = new Set(flow.nodes.map((node) => node.id));
  return ({ severity, node, port }) => (ids.has(node) ? `${severity} ${node} ${port}` : severity);
}

const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

test('the editor and the server find the same problems in damaged flows in Japanese and English', { timeout: 60_000 }, async () => {
  const editors = { ja: loadEditor('ja-JP'), en: loadEditor('en-US') };
  const flowsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-problems-'));
  const random = randomFrom(20261228);
  const differences = [];
  try {
    await withApp(() => startStudio({ flowsDir }), async (app) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const lang = round % 2 === 0 ? 'en' : 'ja';
        const editor = editors[lang];
        const flow = JSON.parse(editor.serializeFlow(editor.templates[round % editor.templates.length]));
        for (let i = round % 5; i >= 0; i -= 1) damage(flow, random);
        let local;
        try {
          local = editor.localProblems(editor.normalizeFlow(flow));
        } catch (error) {
          local = error.message;
        }
        const answer = await fetch(new URL('api/flows/check', app.url), {
          method: 'PUT', body: JSON.stringify(flow),
          headers: { 'Content-Type': 'application/json', 'Accept-Language': lang === 'ja' ? 'ja-JP,en;q=0.9' : 'en-US,en;q=0.9' },
        });
        const body = await answer.text();
        const server = answer.status === 200 ? JSON.parse(body).problems : body;
        if (typeof local === 'string' || typeof server === 'string') {
          if (typeof local !== typeof server) differences.push({ round, lang, local, server: typeof server === 'string' ? server : 'accepted' });
          continue;
        }
        const place = placeIn(flow);
        const here = new Set(local.map(place));
        const there = new Set(server.map(place));
        for (const p of local) if (!there.has(place(p))) differences.push({ round, lang, only: 'editor', ...p });
        for (const p of server) if (!here.has(place(p))) differences.push({ round, lang, only: 'server', ...p });
      }
    });
  } finally {
    fs.rmSync(flowsDir, { recursive: true, force: true });
  }
  assert.equal(differences.length, 0, `${differences.length} differences, first ones:\n${differences.slice(0, 40).map((d) => JSON.stringify(d)).join('\n')}`);
});

test('English editor problems use English wording with no Japanese characters', () => {
  const editor = loadEditor('en-US');
  const sample = JSON.parse(editor.serializeFlow(editor.templates[0]));
  sample.start = 'missing';
  sample.name = '';
  sample.nodes[0].text = '';
  sample.nodes[1].variable = '';
  sample.edges.push({ from: sample.nodes[0].id, port: 'next', to: 'ghost' });
  const problems = editor.localProblems(editor.normalizeFlow(sample));
  assert.ok(problems.length > 0);
  for (const p of problems) {
    assert.ok(p.text.length > 0);
    assert.equal(JAPANESE.test(p.text), false, `Japanese in English editor problem: ${p.text}`);
  }
});
