// End-to-end tests for apps/studio. Run with: node --test tools/e2e/studio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertNoJapanese, launchBrowser } from './browser.mjs';
import {
  encodePcm16,
  encodeWav,
  rms,
  silence,
  speechLike,
  strongestFrequency,
  tone,
} from './audio.mjs';
import {
  fakeSpeechDurationMs,
  fakeSpeechFrequency,
  startFakeAi,
} from './fake_ai.mjs';
import {
  collectAnswer,
  openWebSocket,
  sendSilenceUntil,
  startStudio,
  streamSamples,
  strongestFromFrames,
  waitUntil,
  withApp,
} from './apps_helper.mjs';

function makeFlowsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-flows-'));
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Temp cleanup is best effort.
  }
}

async function httpJson(url, { method = 'GET', body, headers = {}, timeoutMs = 8000 } = {}) {
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs) };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!Object.keys(init.headers).some((name) => name.toLowerCase() === 'content-type')) init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new Error(`${method} ${url} failed: ${err.cause?.code ?? err.name}: ${err.message}`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// Flow builders: the JSON shape fixed by docs/design.md.
// ---------------------------------------------------------------------------

function makeFlow(name, start, nodes, edges, inputs = []) {
  return {
    version: 1,
    name,
    inputs,
    start,
    nodes: nodes.map((node, index) => ({ x: 80 + index * 240, y: 80, ...node })),
    edges,
  };
}

function say(id, title, text) {
  return { id, type: 'say', title, text, barge_in: true };
}

function listen(id, title, variable, silenceMs = 8000) {
  return { id, type: 'listen', title, variable, silence_ms: silenceMs };
}

function end(id, title, text) {
  return { id, type: 'end', title, text };
}

function greetingFlow() {
  return makeFlow(
    'あいさつと振り分け',
    'hello',
    [
      say('hello', 'あいさつ', 'こんにちは。'),
      listen('ask', '用件', 'wish'),
      {
        id: 'sort',
        type: 'branch',
        title: '振り分け',
        cases: [
          { port: 'c1', label: '予約', variable: 'wish', test: 'contains', values: ['予約', '取りたい'] },
          { port: 'c2', label: 'キャンセル', variable: 'wish', test: 'contains', values: ['キャンセル'] },
        ],
      },
      say('book', '予約', '予約ですね。'),
      say('cancel', 'キャンセル', 'キャンセルですね。'),
      say('unknown', 'わからない', 'わかりません。'),
      say('silence_say', '聞こえない', '聞こえませんでした。'),
      end('bye', '終わり', 'ご予約を承りました。'),
      end('bye_cancel', '終わり', 'またのご利用をお待ちしています。'),
      end('bye_unknown', '終わり', 'またどうぞ。'),
      end('bye_silence', '終わり', 'さようなら。'),
    ],
    [
      { from: 'hello', port: 'next', to: 'ask' },
      { from: 'ask', port: 'next', to: 'sort' },
      { from: 'ask', port: 'silence', to: 'silence_say' },
      { from: 'sort', port: 'c1', to: 'book' },
      { from: 'sort', port: 'c2', to: 'cancel' },
      { from: 'sort', port: 'else', to: 'unknown' },
      { from: 'book', port: 'next', to: 'bye' },
      { from: 'cancel', port: 'next', to: 'bye_cancel' },
      { from: 'unknown', port: 'next', to: 'bye_unknown' },
      { from: 'silence_say', port: 'next', to: 'bye_silence' },
    ],
  );
}

function aliveFlow() {
  return makeFlow(
    '生きています',
    'hello',
    [say('hello', 'あいさつ', '生きています。'), end('bye', '終わり', '終了します。')],
    [{ from: 'hello', port: 'next', to: 'bye' }],
  );
}

function modelFlow() {
  return makeFlow(
    '予約を聞く',
    'ask',
    [
      {
        id: 'ask',
        type: 'model',
        title: '予約を聞く',
        instructions: '日付と人数を聞く。今日は{{today}}。',
        silence_ms: 10000,
        max_turns: 20,
        exits: [
          {
            port: 'e1',
            label: '聞けた',
            description: '日付と人数がそろった',
            variables: [
              { name: 'date', description: '予約の日付。例: 2026-12-28' },
              { name: 'people', description: '予約の人数' },
            ],
          },
        ],
      },
      say('saved', 'お礼', 'ありがとうございます。{{date}}に{{people}}名ですね。'),
      end('bye', '終わり', 'ご予約を承りました。'),
      say('fail_say', '失敗', 'AIに接続できませんでした。'),
      end('fail_end', '失敗の終わり', '失敗しました。'),
    ],
    [
      { from: 'ask', port: 'e1', to: 'saved' },
      { from: 'saved', port: 'next', to: 'bye' },
      { from: 'ask', port: 'failed', to: 'fail_say' },
      { from: 'fail_say', port: 'next', to: 'fail_end' },
    ],
    [{ name: 'today', example: '12月28日' }],
  );
}

function callFlow(bookPort) {
  return makeFlow(
    '呼び出し',
    'hello',
    [
      say('hello', 'あいさつ', '用件をどうぞ。'),
      listen('ask', '用件', 'wish'),
      {
        id: 'save',
        type: 'call',
        title: '登録',
        method: 'POST',
        url: `http://127.0.0.1:${bookPort}/book`,
        headers: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'X-Test', value: 'studio-e2e' },
        ],
        body: '{"wish":"{{wish}}","source":"flow"}',
        timeout_ms: 5000,
        save: [{ variable: 'number', path: 'booking.id' }],
      },
      say('done', '番号', '番号は{{number}}です。'),
      say('fail_say', '失敗', '登録できませんでした。'),
      end('bye', '終わり', '終わりました。'),
      end('fail_end', '失敗の終わり', '失敗しました。'),
    ],
    [
      { from: 'hello', port: 'next', to: 'ask' },
      { from: 'ask', port: 'next', to: 'save' },
      { from: 'save', port: 'ok', to: 'done' },
      { from: 'save', port: 'failed', to: 'fail_say' },
      { from: 'done', port: 'next', to: 'bye' },
      { from: 'fail_say', port: 'next', to: 'fail_end' },
    ],
  );
}

function voiceFlow(answerSentence) {
  return makeFlow(
    '声で質問',
    'listen1',
    [
      listen('listen1', '質問', 'question', 10000),
      {
        id: 'talk',
        type: 'model',
        title: '答える',
        instructions: '質問に丁寧に答える。',
        silence_ms: 10000,
        max_turns: 20,
        exits: [{ port: 'e1', label: '答えた', description: '答え終わった', variables: [] }],
      },
      end('bye', '終わり', ''),
    ],
    [
      { from: 'listen1', port: 'next', to: 'talk' },
      { from: 'talk', port: 'e1', to: 'bye' },
    ],
  );
}

// ---------------------------------------------------------------------------
// Talk client helpers.
// ---------------------------------------------------------------------------

async function startTalk(talk, flow, inputs = {}, realCalls = false) {
  const fromSeq = talk.nextSeq;
  talk.sendJson({ type: 'start', flow, inputs, real_calls: realCalls });
  const session = await talk.waitForTextType('session', { fromSeq, timeoutMs: 5000, description: 'the talk session to start (type session)' });
  assert.ok(session.json.id !== undefined && String(session.json.id).length > 0, `session message should carry an id: ${session.text}`);
  return { fromSeq, session };
}

function talkMessages(talk, fromSeq = 0) {
  return talk.messages
    .filter((msg) => msg.seq >= fromSeq && msg.kind === 'text' && msg.json !== null)
    .map((msg) => msg.json);
}

function mergeVariables(messages) {
  const values = {};
  for (const msg of messages) {
    if (msg.type === 'variables' && msg.values && typeof msg.values === 'object') Object.assign(values, msg.values);
  }
  return values;
}

function says(messages) {
  return messages.filter((msg) => msg.type === 'say').map((msg) => msg.text);
}

async function closeQuietly(talk) {
  if (!talk) return;
  try {
    await talk.close({ timeoutMs: 800 });
  } catch {
    // The test already failed or the server closed it.
  }
}

// ---------------------------------------------------------------------------
// 1. Flows API.
// ---------------------------------------------------------------------------

test('studio flows list, save, read back, report problems on save, and refuse bad names and oversized files', async () => {
  const dir = makeFlowsDir();
  const minimal = makeFlow('短い流れ', 'hello', [say('hello', 'あいさつ', 'こんにちは。'), end('bye', '終わり', 'さようなら。')], [
    { from: 'hello', port: 'next', to: 'bye' },
  ]);
  try {
    await withApp(() => startStudio({ flowsDir: dir }), async (app) => {
      const listUrl = new URL('api/flows', app.url).toString();
      const initial = await httpJson(listUrl);
      assert.equal(initial.status, 200, `GET /api/flows should be 200, got ${initial.status}: ${initial.text.slice(0, 300)}`);
      assert.deepEqual(initial.json, [], 'a fresh flows folder should list no flows');

      const booking = { ...greetingFlow(), name: '予約の受付' };
      const savedBooking = await httpJson(new URL('api/flows/booking', app.url).toString(), { method: 'PUT', body: booking });
      assert.equal(savedBooking.status, 200, `PUT /api/flows/booking should be 200, got ${savedBooking.status}: ${savedBooking.text.slice(0, 300)}`);
      assert.ok(savedBooking.json && Array.isArray(savedBooking.json.problems), `PUT response should be {"problems":[...]}: ${savedBooking.text.slice(0, 300)}`);
      assert.equal(savedBooking.json.problems.filter((p) => p.severity === 'error').length, 0, `a valid flow should have no errors: ${JSON.stringify(savedBooking.json.problems)}`);

      const readBack = await httpJson(new URL('api/flows/booking', app.url).toString());
      assert.equal(readBack.status, 200, `GET /api/flows/booking should be 200, got ${readBack.status}: ${readBack.text.slice(0, 300)}`);
      assert.deepEqual(readBack.json, booking, 'the saved flow should be read back exactly as sent');

      const savedMinimal = await httpJson(new URL('api/flows/minimal', app.url).toString(), { method: 'PUT', body: minimal });
      assert.equal(savedMinimal.status, 200);
      assert.ok(Array.isArray(savedMinimal.json?.problems), `PUT response should hold problems: ${savedMinimal.text.slice(0, 300)}`);
      assert.equal(savedMinimal.json.problems.filter((p) => p.severity === 'error').length, 0, `minimal flow errors: ${JSON.stringify(savedMinimal.json.problems)}`);

      const listed = await httpJson(listUrl);
      assert.equal(listed.status, 200);
      assert.ok(Array.isArray(listed.json), `flow list should be an array: ${listed.text.slice(0, 300)}`);
      assert.equal(listed.json.length, 2, `flow list should hold both flows: ${JSON.stringify(listed.json)}`);
      const byId = new Map(listed.json.map((entry) => [entry.id, entry]));
      assert.equal(byId.get('booking')?.name, '予約の受付');
      assert.equal(byId.get('minimal')?.name, '短い流れ');

      // A flow with problems is still saved, and the problems come back.
      const broken = makeFlow(
        '壊れた流れ',
        'hello',
        [{ id: 'hello', type: 'say', title: 'あいさつ', text: 'こんにちは。', barge_in: true }],
        [{ from: 'hello', port: 'next', to: 'missing_node' }],
      );
      const savedBroken = await httpJson(new URL('api/flows/broken', app.url).toString(), { method: 'PUT', body: broken });
      assert.equal(savedBroken.status, 200, `PUT of a flow with problems should still save (200), got ${savedBroken.status}: ${savedBroken.text.slice(0, 300)}`);
      const problems = savedBroken.json?.problems;
      assert.ok(Array.isArray(problems) && problems.length > 0, `a flow with problems should return them: ${savedBroken.text.slice(0, 400)}`);
      const errorProblem = problems.find((p) => p.severity === 'error');
      assert.ok(errorProblem, `problems should include an error: ${JSON.stringify(problems)}`);
      assert.equal(typeof errorProblem.text, 'string');
      assert.ok(errorProblem.text.length > 0, 'problem text should explain the error');
      for (const field of ['node', 'field', 'port', 'severity']) {
        assert.ok(field in errorProblem, `problem should have a ${field} field: ${JSON.stringify(errorProblem)}`);
      }
      const brokenRead = await httpJson(new URL('api/flows/broken', app.url).toString());
      assert.equal(brokenRead.status, 200);
      assert.deepEqual(brokenRead.json, broken, 'a flow with problems should be saved unchanged');

      // Names that try to leave the flows folder are refused.
      const traversal = await httpJson(new URL('api/flows/..%2Fx', app.url).toString(), { method: 'PUT', body: minimal });
      assert.ok(traversal.status >= 400 && traversal.status < 500, `PUT /api/flows/..%2Fx should be refused with 4xx, got ${traversal.status}: ${traversal.text.slice(0, 300)}`);
      const traversalGet = await httpJson(new URL('api/flows/..%2Fx', app.url).toString());
      assert.ok(traversalGet.status >= 400 && traversalGet.status < 500, `GET /api/flows/..%2Fx should be refused with 4xx, got ${traversalGet.status}`);
      assert.equal(fs.existsSync(path.join(path.dirname(dir), 'x.json')), false, 'a traversal name must not create x.json beside the flows folder');

      // A file over the limit is refused and not saved.
      const hugeFlow = { ...minimal, name: '大きすぎる流れ', padding: 'x'.repeat(16 * 1024 * 1024) };
      const huge = await httpJson(new URL('api/flows/too-big', app.url).toString(), { method: 'PUT', body: hugeFlow, timeoutMs: 20_000 }).catch((err) => ({ error: err }));
      if (huge.error) {
        assert.fail(`PUT of a 16 MiB flow should be refused with an HTTP error status, not fail the connection: ${huge.error.message}`);
      }
      assert.ok(huge.status >= 400 && huge.status < 500, `a 16 MiB flow should be refused with 4xx, got ${huge.status}: ${huge.text.slice(0, 200)}`);
      const afterHuge = await httpJson(new URL('api/flows/too-big', app.url).toString());
      assert.ok(afterHuge.status >= 400 && afterHuge.status < 500, `the oversized flow must not be saved; GET returned ${afterHuge.status}`);
      const listedAfter = await httpJson(listUrl);
      assert.equal(listedAfter.json.some((entry) => entry.id === 'too-big'), false, 'the oversized flow must not appear in the flow list');
    });
  } finally {
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 2. Text try-out without a model.
// ---------------------------------------------------------------------------

test('studio text try-out without a model walks say, listen, branch, variables and end, and silence takes the silence way', async () => {
  const dir = makeFlowsDir();
  const flow = greetingFlow();
  try {
    await withApp(() => startStudio({ flowsDir: dir }), async (app) => {
      const runText = async (label, inputText, checks) => {
        const talk = await openWebSocket(app.wsUrl, { label: `talk ${label}` });
        try {
          const { fromSeq } = await startTalk(talk, flow);
          const first = talk.messages[fromSeq];
          assert.equal(first.kind, 'text');
          assert.equal(first.json?.type, 'session', `the first reply should be session, got ${first.text.slice(0, 200)}`);
          const listenMsg = await talk.waitForTextType('listen', { fromSeq, timeoutMs: 4000, description: `the listen step in the ${label} run` });
          const beforeListen = talkMessages(talk, fromSeq).filter((msg) => msg.type === 'say' || msg.type === 'node');
          assert.ok(beforeListen.some((msg) => msg.type === 'say' && msg.text === 'こんにちは。'), `${label}: expected the opening say before listen: ${JSON.stringify(beforeListen)}`);
          assert.ok(
            talk.messages.slice(fromSeq, listenMsg.seq).some((msg) => msg.kind === 'text' && msg.json?.type === 'node' && msg.json.id === 'hello'),
            `${label}: expected node hello before listen`,
          );
          talk.sendJson({ type: 'text', text: inputText });
          await talk.waitForTextType('end', { fromSeq, timeoutMs: 5000, description: `the ${label} run to reach end` });
          const msgs = talkMessages(talk, fromSeq);
          checks(msgs, talk, fromSeq);
        } finally {
          await closeQuietly(talk);
        }
      };

      await runText('予約', '予約を取りたい', (msgs) => {
        const step = (name) => msgs.findIndex((msg) => msg.type === name);
        const node = (id) => msgs.findIndex((msg) => msg.type === 'node' && msg.id === id);
        const sayText = (text) => msgs.findIndex((msg) => msg.type === 'say' && msg.text === text);
        const order = [
          ['session', step('session')],
          ['node hello', node('hello')],
          ['say こんにちは。', sayText('こんにちは。')],
          ['node ask', node('ask')],
          ['listen', step('listen')],
          ['user', step('user')],
          ['node book', node('book')],
          ['say 予約ですね。', sayText('予約ですね。')],
          ['node bye', node('bye')],
          ['say ご予約を承りました。', sayText('ご予約を承りました。')],
          ['end', step('end')],
        ];
        let previous = -1;
        for (const [name, index] of order) {
          assert.ok(index > previous, `予約 run: expected ${name} after step ${previous}, got order ${JSON.stringify(msgs.map((m) => m.type === 'node' ? `node:${m.id}` : m.type === 'say' ? `say:${m.text}` : m.type))}`);
          previous = index;
        }
        const user = msgs.find((msg) => msg.type === 'user');
        assert.ok(user.text.includes('予約'), `user message should echo the typed words: ${user.text}`);
        const values = mergeVariables(msgs);
        assert.ok(String(values.wish ?? '').includes('予約'), `variables should hold wish=予約を取りたい: ${JSON.stringify(values)}`);
        const spoken = says(msgs);
        assert.ok(spoken.includes('予約ですね。'), `branch c1 should speak 予約ですね。: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('ご予約を承りました。'), `end should speak its text: ${JSON.stringify(spoken)}`);
        assert.equal(spoken.includes('キャンセルですね。'), false);
        assert.equal(spoken.includes('わかりません。'), false);
      });

      await runText('キャンセル', 'キャンセルしたい', (msgs) => {
        const spoken = says(msgs);
        assert.ok(spoken.includes('キャンセルですね。'), `branch c2 should be taken: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('またのご利用をお待ちしています。'));
        assert.equal(spoken.includes('予約ですね。'), false);
        assert.equal(msgs.some((msg) => msg.type === 'node' && msg.id === 'cancel'), true);
      });

      await runText('その他', '雑談です', (msgs) => {
        const spoken = says(msgs);
        assert.ok(spoken.includes('わかりません。'), `branch else should be taken: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('またどうぞ。'));
        assert.equal(spoken.includes('予約ですね。'), false);
        assert.equal(spoken.includes('キャンセルですね。'), false);
        assert.equal(msgs.some((msg) => msg.type === 'node' && msg.id === 'unknown'), true);
      });

      // Silence while listening takes the silence edge.
      const quiet = await openWebSocket(app.wsUrl, { label: 'talk silence' });
      try {
        const { fromSeq } = await startTalk(quiet, flow);
        await quiet.waitForTextType('listen', { fromSeq, timeoutMs: 4000, description: 'the listen step in the silence run' });
        quiet.sendJson({ type: 'silence' });
        await quiet.waitForTextType('end', { fromSeq, timeoutMs: 5000, description: 'the silence run to reach end' });
        const msgs = talkMessages(quiet, fromSeq);
        const spoken = says(msgs);
        assert.ok(spoken.includes('聞こえませんでした。'), `silence should take the silence way: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('さようなら。'), `the silence way should reach its end: ${JSON.stringify(spoken)}`);
        assert.equal(spoken.includes('予約ですね。'), false);
        assert.equal(spoken.includes('キャンセルですね。'), false);
        assert.ok(msgs.some((msg) => msg.type === 'node' && msg.id === 'silence_say'), `expected node silence_say: ${JSON.stringify(msgs.map((m) => m.type === 'node' ? `node:${m.id}` : m.type))}`);
      } finally {
        await closeQuietly(quiet);
      }
    });
  } finally {
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 3. Model flow with a tool call that takes an exit.
// ---------------------------------------------------------------------------

function walkSchema(schema, schemaPath, visit) {
  if (!schema || typeof schema !== 'object') return null;
  const children = [
    ...Object.entries(schema.properties ?? {}),
    ...Object.entries(schema.$defs ?? {}),
    ...Object.entries(schema.definitions ?? {}),
    ...Object.entries(schema.items?.properties ?? {}),
  ];
  for (const [name, sub] of children) {
    if (!sub || typeof sub !== 'object') continue;
    const childPath = [...schemaPath, name];
    const found = visit(name, sub, childPath);
    if (found) return found;
    const nested = walkSchema(sub, childPath, visit);
    if (nested) return nested;
    for (const [key, ref] of Object.entries(schema.$defs ?? schema.definitions ?? {})) {
      if (sub.$ref && String(sub.$ref).endsWith(`/${key}`)) {
        const refFound = walkSchema(ref, childPath, visit);
        if (refFound) return refFound;
      }
    }
  }
  return null;
}

function setAtPath(target, keys, value) {
  let cursor = target;
  for (let i = 0; i < keys.length - 1; i++) {
    if (!cursor[keys[i]] || typeof cursor[keys[i]] !== 'object') cursor[keys[i]] = {};
    cursor = cursor[keys[i]];
  }
  cursor[keys[keys.length - 1]] = value;
}

/**
 * Build a tool call that takes an exit from the request the app actually sent:
 * the exit property is found by looking for the port or label in enums/consts,
 * or by matching a one-tool-per-exit name/description.
 */
function toolCallForExit(body, { port, label, description, values = {} }) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  assert.ok(tools.length > 0, `the request to the AI should carry the exits as tools: ${JSON.stringify(body).slice(0, 1200)}`);
  const candidates = [port, label, description].filter((value) => typeof value === 'string' && value.length > 0);
  let chosen = null;
  let exitHit = null;
  for (const tool of tools) {
    const fn = tool.function ?? tool;
    const hit = walkSchema(fn.parameters ?? {}, [], (name, schema, schemaPath) => {
      for (const candidate of candidates) {
        if (Array.isArray(schema.enum) && schema.enum.includes(candidate)) return { path: schemaPath, value: candidate };
        if (schema.const === candidate) return { path: schemaPath, value: candidate };
        if (schema.description && schema.description.includes(candidate) && ['exit', 'port', 'choice', 'label', 'name'].includes(name.toLowerCase())) {
          return { path: schemaPath, value: candidate };
        }
      }
      return null;
    });
    if (hit) {
      chosen = tool;
      exitHit = hit;
      break;
    }
  }
  if (!chosen) {
    for (const tool of tools) {
      const fn = tool.function ?? tool;
      const text = `${fn.name ?? ''} ${fn.description ?? ''} ${JSON.stringify(fn.parameters ?? {})}`;
      if (candidates.some((candidate) => text.includes(candidate))) {
        chosen = tool;
        break;
      }
    }
  }
  assert.ok(chosen, `could not find a tool for exit ${port} (${label}) in the request: ${JSON.stringify(tools).slice(0, 1600)}`);
  const fn = chosen.function ?? chosen;
  const args = {};
  for (const [name, value] of Object.entries(values)) {
    const hit = walkSchema(fn.parameters ?? {}, [], (prop, schema, schemaPath) => (prop === name ? { path: schemaPath, schema } : null));
    const keys = hit?.path ?? [name];
    const schema = hit?.schema;
    let typed = String(value);
    if (schema?.type === 'integer' || schema?.type === 'number') typed = Number(value);
    else if (schema?.type === 'boolean') typed = Boolean(value);
    setAtPath(args, keys, typed);
  }
  if (exitHit) setAtPath(args, exitHit.path, exitHit.value);
  const argumentsJson = JSON.stringify(args);
  return {
    toolName: fn.name,
    args,
    toolCall: { id: 'call_exit_1', type: 'function', function: { name: fn.name, arguments: argumentsJson } },
  };
}

/** Some apps may wait for the user's first line before calling the model. */
async function askModelOnce(talk, triggerSeen, fromSeq, timeoutMs = 5000) {
  let nudged = false;
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (triggerSeen()) return 'ai';
    const listen = talk.messages.find((msg) => msg.seq >= fromSeq && msg.kind === 'text' && msg.json?.type === 'listen');
    if (listen && !nudged) {
      nudged = true;
      talk.sendJson({ type: 'text', text: '2026-12-29に2名でお願いします。' });
    }
    if (talk.closed) throw new Error(`waiting for the model flow to call the AI: ${talk.describe(fromSeq)}`);
    if (performance.now() >= deadline) throw new Error(`waiting for the model flow to call the AI timed out after ${timeoutMs} ms; ${talk.describe(fromSeq)}`);
    await delay(20);
  }
}

test('studio model flow sends model, filled instructions and exits as tools, takes the exit tool call and fills variables', async () => {
  const dir = makeFlowsDir();
  const fake = await startFakeAi();
  const apiKey = 'sk-studio-secret-e2e-3';
  const flow = modelFlow();
  const captured = { bodies: [], preparationError: null };
  fake.chat.push((body) => {
    captured.bodies.push(body);
    try {
      const call = toolCallForExit(body, { port: 'e1', label: '聞けた', description: '日付と人数がそろった', values: { date: '2026-12-29', people: '2' } });
      return { content: '', tool_calls: [call.toolCall], fragmentSize: 3 };
    } catch (err) {
      captured.preparationError = err;
      throw err;
    }
  });
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1`, apiKey }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'model flow talk' });
      try {
        const { fromSeq } = await startTalk(talk, flow, { today: '12月28日' });
        await askModelOnce(talk, () => fake.chatRequests.length > 0, fromSeq, 6000);
        await talk.waitForTextType('end', { fromSeq, timeoutMs: 7000, description: 'the model flow to take exit e1 and reach end' });
        assert.ifError(captured.preparationError);
        assert.ok(fake.chatRequests.length >= 1, 'the fake AI should have received the chat request');
        const request = fake.chatRequests[0];
        const body = request.json;
        assert.ifError(captured.preparationError);
        assert.equal(request.status, 200, `fake AI chat request failed: ${JSON.stringify(body)}`);
        assert.equal(request.method, 'POST');
        assert.equal(request.path, '/v1/chat/completions');
        assert.equal(body.model, 'test-model', `request should hold the configured model name: ${JSON.stringify(body.model)}`);
        const messageText = (body.messages ?? [])
          .map((msg) => (typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '')))
          .join('\n');
        assert.ok(messageText.includes('日付と人数を聞く'), `request should hold the instructions: ${messageText.slice(0, 600)}`);
        assert.ok(messageText.includes('今日は12月28日。'), `instructions should have {{today}} filled in: ${messageText.slice(0, 600)}`);
        assert.ok(Array.isArray(body.tools) && body.tools.length > 0, `request should hold exits as tools: ${JSON.stringify(body).slice(0, 800)}`);
        const toolsText = JSON.stringify(body.tools);
        for (const needle of ['e1', 'date', 'people']) {
          assert.ok(toolsText.includes(needle), `tools should describe exit e1 / its variables (missing ${needle}): ${toolsText.slice(0, 1600)}`);
        }
        assert.ok(toolsText.includes('聞けた') || toolsText.includes('日付と人数がそろった'), `tools should carry the exit label or description: ${toolsText.slice(0, 1600)}`);
        assert.equal(request.headers.authorization, `Bearer ${apiKey}`, 'the API key should go to the AI service as a Bearer token');

        const msgs = talkMessages(talk, fromSeq);
        const values = mergeVariables(msgs);
        assert.equal(String(values.date), '2026-12-29', `exit value date should arrive in variables: ${JSON.stringify(values)}`);
        assert.equal(String(values.people), '2', `exit value people should arrive in variables: ${JSON.stringify(values)}`);
        const spoken = says(msgs);
        assert.ok(spoken.join('').includes('ありがとうございます。2026-12-29に2名ですね。'), `the next say should use the filled variables: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('ご予約を承りました。'), `the flow should reach its end say: ${JSON.stringify(spoken)}`);
        assert.equal(spoken.includes('AIに接続できませんでした。'), false, 'the failure path must not run');
        assert.equal(msgs.some((msg) => msg.type === 'node' && msg.id === 'saved'), true, 'the flow should move to the node on exit e1');

        const talkText = talk.messages.filter((msg) => msg.kind === 'text').map((msg) => msg.text).join('\n');
        assert.equal(talkText.includes(apiKey), false, 'the API key must not be sent to the browser over /api/talk');
        const page = await httpJson(app.url);
        assert.equal(page.status, 200);
        assert.equal(page.text.includes(apiKey), false, 'the API key must not be in the page HTML');
        const flows = await httpJson(new URL('api/flows', app.url).toString());
        assert.equal(flows.text.includes(apiKey), false, 'the API key must not be in the flows API');
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    await fake.close();
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 4. call nodes, real and answered by a person.
// ---------------------------------------------------------------------------

test('studio call waits for call_result when real_calls is false and really calls the HTTP server when true, with the flow headers and body', async () => {
  const dir = makeFlowsDir();
  const bookRequests = [];
  let nextId = 42;
  const bookServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const record = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      bookRequests.push(record);
      const id = req.url === '/book' && req.method === 'POST' ? nextId++ : 0;
      const payload = Buffer.from(JSON.stringify({ booking: { id } }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': payload.length });
      res.end(payload);
    });
  });
  await new Promise((resolve, reject) => {
    bookServer.once('error', reject);
    bookServer.listen(0, '127.0.0.1', resolve);
  });
  const bookPort = bookServer.address().port;
  const flow = callFlow(bookPort);
  const apiKey = 'sk-studio-secret-e2e-4';
  const expectedUrl = `http://127.0.0.1:${bookPort}/book`;
  const expectedBody = '{"wish":"予約","source":"flow"}';
  try {
    await withApp(() => startStudio({ flowsDir: dir, apiKey }), async (app) => {
      // real_calls: false -> the human answers the call message.
      const manual = await openWebSocket(app.wsUrl, { label: 'manual call talk' });
      try {
        const { fromSeq } = await startTalk(manual, flow, {}, false);
        await manual.waitForTextType('listen', { fromSeq, timeoutMs: 4000, description: 'the listen step before the call node' });
        manual.sendJson({ type: 'text', text: '予約' });
        const callMsg = await manual.waitForTextType('call', { fromSeq, timeoutMs: 4000, description: 'a {type:"call"} message while real_calls is false' });
        assert.equal(callMsg.json.method, 'POST');
        assert.equal(callMsg.json.url, expectedUrl);
        assert.equal(callMsg.json.body, expectedBody, `the call message body should be the flow body with {{wish}} filled in: ${callMsg.text}`);
        assert.equal(bookRequests.length, 0, `real_calls:false must not call the real server, but it already received ${JSON.stringify(bookRequests)}`);
        manual.sendJson({ type: 'call_result', status: 200, body: JSON.stringify({ booking: { id: 42 } }) });
        await manual.waitForTextType('end', { fromSeq, timeoutMs: 5000, description: 'the manually answered call flow to reach end' });
        assert.equal(bookRequests.length, 0, `real_calls:false must never reach the real server; it received ${JSON.stringify(bookRequests)}`);
        const msgs = talkMessages(manual, fromSeq);
        const values = mergeVariables(msgs);
        assert.equal(String(values.number), '42', `booking.id from call_result should land in variable number: ${JSON.stringify(values)}`);
        const spoken = says(msgs);
        assert.ok(spoken.includes('番号は42です。'), `the say after the call should use number=42: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('終わりました。'), `the flow should reach its end: ${JSON.stringify(spoken)}`);
        assert.equal(spoken.includes('登録できませんでした。'), false);
      } finally {
        await closeQuietly(manual);
      }

      // real_calls: true -> the app itself calls our HTTP server and saves from its JSON.
      nextId = 77;
      const real = await openWebSocket(app.wsUrl, { label: 'real call talk' });
      try {
        const { fromSeq } = await startTalk(real, flow, {}, true);
        await real.waitForTextType('listen', { fromSeq, timeoutMs: 4000, description: 'the listen step before the real call node' });
        real.sendJson({ type: 'text', text: '予約' });
        const record = await waitUntil(() => bookRequests[0] ?? null, {
          timeoutMs: 5000,
          description: 'the studio app to POST to our /book server in real_calls:true mode',
        });
        assert.equal(record.method, 'POST');
        assert.equal(record.url, '/book');
        const header = (name) => record.headers[name.toLowerCase()];
        assert.match(String(header('content-type')), /^application\/json\b/, `Content-Type should come from the flow: ${JSON.stringify(record.headers)}`);
        assert.equal(header('x-test'), 'studio-e2e', `X-Test should come from the flow: ${JSON.stringify(record.headers)}`);
        assert.equal(record.body, expectedBody, `the request body should be the flow body with {{wish}} filled in: ${JSON.stringify(record.body)}`);
        const headerText = Object.entries(record.headers).map(([key, value]) => `${key}: ${value}`).join('\n');
        assert.equal(headerText.includes(apiKey), false, `the studio API key must not be sent to the call target: ${headerText}`);
        await real.waitForTextType('end', { fromSeq, timeoutMs: 5000, description: 'the real call flow to reach end after the book server answered' });
        const msgs = talkMessages(real, fromSeq);
        const values = mergeVariables(msgs);
        assert.equal(String(values.number), '77', `booking.id from the real HTTP response should land in variable number: ${JSON.stringify(values)}`);
        const spoken = says(msgs);
        assert.ok(spoken.includes('番号は77です。'), `the say after the real call should use number=77: ${JSON.stringify(spoken)}`);
        assert.ok(spoken.includes('終わりました。'), `the flow should reach its end: ${JSON.stringify(spoken)}`);
        assert.equal(spoken.includes('登録できませんでした。'), false);
      } finally {
        await closeQuietly(real);
      }
    });
  } finally {
    await new Promise((resolve) => {
      bookServer.closeAllConnections();
      bookServer.close(() => resolve());
    });
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 5. Voice try-out with fake AI.
// ---------------------------------------------------------------------------

function voiceUtterance() {
  const speech = speechLike(1200, { sampleRate: 16000, amplitude: 0.42 });
  const lowTone = tone(400, 1200, { sampleRate: 16000, amplitude: 0.22 });
  const marker = tone(1000, 250, { sampleRate: 16000, amplitude: 0.45 });
  const out = new Float32Array(silence(300, { sampleRate: 16000 }).length + speech.length);
  const lead = silence(300, { sampleRate: 16000 }).length;
  for (let i = 0; i < speech.length; i++) {
    let value = speech[i] + lowTone[i];
    if (i < marker.length) value += marker[i];
    out[lead + i] = Math.max(-1, Math.min(1, value));
  }
  return out;
}

test('studio voice try-out transcribes speech from a WAV that contains the start of the speech and streams the TTS answer back in real time', async () => {
  const dir = makeFlowsDir();
  const fake = await startFakeAi();
  const apiKey = 'sk-studio-secret-e2e-5';
  const transcript = '今日の予定を教えて';
  const answerSentence = 'こんにちは。今日はいい天気ですね。';
  const flow = voiceFlow(answerSentence);
  const captured = { bodies: [], preparationError: null };
  fake.transcriptions.push(transcript);
  fake.chat.push((body) => {
    captured.bodies.push(body);
    try {
      const call = toolCallForExit(body, { port: 'e1', label: '答えた', description: '答え終わった', values: {} });
      return { content: answerSentence, tool_calls: [call.toolCall], fragmentSize: 4 };
    } catch (err) {
      captured.preparationError = err;
      throw err;
    }
  });
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1`, apiKey }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'voice talk' });
      try {
        const { fromSeq } = await startTalk(talk, flow, {});
        const listenMsg = await talk.waitForTextType('listen', { fromSeq, timeoutMs: 5000, description: 'the listen step before the voice model turn' });
        const afterListen = talk.nextSeq;

        const utterance = voiceUtterance();
        await streamSamples(talk, utterance);
        const gotUser = await sendSilenceUntil(talk, () => talk.messages.some((msg) => msg.seq >= afterListen && msg.kind === 'text' && msg.json?.type === 'user'), {
          maxMs: 3000,
        });
        assert.ok(gotUser.met, `no {type:"user"} message after sending speech and silence; ${talk.describe(afterListen)}`);
        const userMsg = talk.messages.find((msg) => msg.seq >= afterListen && msg.kind === 'text' && msg.json?.type === 'user');
        assert.equal(userMsg.json.text, transcript, `the user message should carry the scripted transcription: ${userMsg.text}`);
        assert.ok(userMsg.seq > listenMsg.seq, 'the user message should come after listen');

        await askModelOnce(talk, () => fake.chatRequests.length > 0, fromSeq, 5000);
        await talk.waitForTextType('end', { fromSeq, timeoutMs: 6000, description: 'the voice flow to speak its answer, take exit e1 and reach end' });
        assert.ifError(captured.preparationError);

        // The transcription upload.
        assert.ok(fake.transcriptionRequests.length >= 1, 'the fake AI should have received a transcription request');
        const tx = fake.transcriptionRequests[0];
        assert.equal(tx.status, 200, `transcription request failed: ${tx.transcript ?? tx.rawBody?.length}`);
        assert.equal(tx.finished, true);
        assert.equal(tx.fields?.model, 'whisper-1', `transcription should name the configured stt model: ${JSON.stringify(tx.fields)}`);
        const file = tx.file;
        assert.ok(file, 'transcription request should hold a file part');
        assert.equal(file.sampleRate, 16000, 'Transcribe should get a 16 kHz WAV');
        assert.equal(file.channels, 1, 'Transcribe WAV should be mono');
        assert.equal(file.bitsPerSample, 16, 'Transcribe WAV should be 16-bit');
        assert.ok(file.audio && file.audio.length > 0, 'the fake AI should have decoded audio from the uploaded WAV');
        const uploaded = file.audio;
        const uploadedMs = (uploaded.length / file.sampleRate) * 1000;
        assert.ok(uploadedMs >= 700, `the uploaded WAV should hold the utterance (at least 700 ms), got ${uploadedMs.toFixed(0)} ms`);
        // Find the first 20 ms frame with sound.
        let firstVoicedFrame = -1;
        let voicedFrames = 0;
        for (let start = 0; start + 320 <= uploaded.length; start += 320) {
          const frame = uploaded.subarray(start, start + 320);
          if (rms(frame) > 0.02) {
            if (firstVoicedFrame < 0) firstVoicedFrame = start / 320;
            voicedFrames++;
          }
        }
        assert.ok(firstVoicedFrame >= 0, 'the uploaded WAV contains no sound at all');
        assert.ok(firstVoicedFrame * 20 <= 700, `the start of the speech should be near the start of the WAV; first voiced frame was at ${firstVoicedFrame * 20} ms of ${uploadedMs.toFixed(0)} ms`);
        assert.ok(voicedFrames * 20 >= 600, `the uploaded WAV should hold most of the speech, voiced frames total ${voicedFrames * 20} ms of ${uploadedMs.toFixed(0)} ms`);
        const startWindow = uploaded.subarray(firstVoicedFrame * 320, firstVoicedFrame * 320 + 240 * 16); // 240 ms = 3840 samples
        const startPeak = strongestFrequency(startWindow, { sampleRate: 16000, candidates: [120, 400, 1000] });
        assert.equal(startPeak, 1000, `the first voiced part of the uploaded WAV should be the 1000 Hz marker at the start of the speech; strongest candidate was ${startPeak} Hz (audio ${uploadedMs.toFixed(0)} ms, first voiced at ${firstVoicedFrame * 20} ms)`);
        assert.equal(tx.headers.authorization, `Bearer ${apiKey}`, 'the API key should go to the transcription service');

        // The chat request holds the user's transcribed words.
        assert.ok(fake.chatRequests.length >= 1, 'the fake AI should have received a chat request');
        assert.equal(fake.chatRequests[0].headers.authorization, `Bearer ${apiKey}`, 'the API key should go to the chat service');
        const chatText = (fake.chatRequests[0].json.messages ?? [])
          .map((msg) => (typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '')))
          .join('\n');
        assert.ok(chatText.includes(transcript), `the chat request should carry the transcribed user words (${transcript}): ${chatText.slice(0, 800)}`);

        // The speech request (voice.Sentences splits into sentences at 。).
        assert.ok(fake.speechRequests.length >= 1, 'the fake AI should have received a speech request');
        await waitUntil(
          () => fake.speechRequests.map((r) => r.json.input).join('') === answerSentence,
          { timeoutMs: 5000, description: 'all sentences of the model answer to be sent to speech synthesis' },
        );
        for (const speechReq of fake.speechRequests) {
          assert.equal(speechReq.headers.authorization, `Bearer ${apiKey}`, 'the API key should go to the speech service');
          assert.ok(['pcm', 'wav'].includes(speechReq.json.response_format ?? 'wav'), `speech response_format should be pcm or wav: ${speechReq.json.response_format}`);
        }
        assert.equal(fake.speechRequests.map((r) => r.json.input).join(''), answerSentence, `the speech requests should synthesize the full model answer`);

        // The answer audio comes back as 20 ms binary frames paced in real time.
        const answer = await collectAnswer(talk, {
          fromSeq: userMsg.seq + 1,
          timeoutMs: 5000,
          voicedRms: 0.008,
          description: 'the TTS answer sound after the user message',
        });
        assert.ok(answer.voicedFrames.length > 0, `no voiced answer sound arrived after the user message; ${talk.describe(userMsg.seq)}`);
        const sentences = fake.speechRequests.map((r) => r.json.input);
        assert.equal(sentences.join(''), answerSentence);
        let frameAt = 0;
        for (const sentence of sentences) {
          const expectedFrames = Math.round(fakeSpeechDurationMs(sentence) / 20);
          const slice = answer.voicedFrames.slice(frameAt, frameAt + expectedFrames);
          assert.ok(slice.length > 0, `no voiced frames for sentence ${JSON.stringify(sentence)}`);
          const expectedFreq = fakeSpeechFrequency(sentence);
          const peak = strongestFromFrames(slice);
          assert.ok(
            Math.abs(peak - expectedFreq) <= 25,
            `TTS answer for ${JSON.stringify(sentence)} should sound at ${expectedFreq} Hz, strongest was ${peak.toFixed(1)} Hz (${slice.length} voiced frames)`,
          );
          frameAt += expectedFrames;
        }
        const expectedMs = fakeSpeechDurationMs(answerSentence);
        assert.ok(
          Math.abs(answer.voicedDurationMs - expectedMs) <= expectedMs * 0.15 + 40,
          `TTS answer should last about ${expectedMs} ms (60 ms per character), voiced frames totaled ${answer.voicedDurationMs} ms`,
        );
        let maxAhead = -Infinity;
        answer.frames.forEach((frame, index) => {
          const ahead = (index + 1) * 20 - (frame.at - answer.firstFrameAt);
          if (ahead > maxAhead) maxAhead = ahead;
        });
        assert.ok(maxAhead <= 400, `TTS answer came ${maxAhead.toFixed(0)} ms ahead of the clock (limit 400 ms; ${answer.frames.length} frames)`);
        const span = answer.lastVoicedAt - answer.firstFrameAt;
        assert.ok(span >= answer.voicedDurationMs * 0.7, `TTS answer sound should be paced in real time: ${answer.voicedDurationMs} ms of sound arrived in ${span.toFixed(0)} ms of wall time`);
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    await fake.close();
    removeDir(dir);
  }
});

test('studio WebSocket voice try-out sends flush when interrupted, stops old audio and answers the new words', async () => {
  const dir = makeFlowsDir();
  const fake = await startFakeAi();
  const flow = makeFlow(
    'interrupt',
    'hello',
    [
      say('hello', 'Greeting', 'This is a long opening sentence that should be interrupted cleanly.'),
      listen('ask', 'Ask', 'wish', 8000),
      end('bye', 'End', 'Got {{wish}}.'),
    ],
    [
      { from: 'hello', port: 'next', to: 'ask' },
      { from: 'ask', port: 'next', to: 'bye' },
      { from: 'ask', port: 'silence', to: 'bye' },
    ],
  );
  fake.transcriptions.push('make it four');
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1` }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'interrupt talk' });
      try {
        // Send one quiet frame so Studio enables WebSocket audio before starting the flow.
        talk.send(encodePcm16(new Float32Array(320)), 'enable ws audio');
        const { fromSeq } = await startTalk(talk, flow, {});
        await waitUntil(
          () => (talk.binaryMessages(fromSeq).length >= 10 ? true : null),
          { timeoutMs: 5000, description: 'opening say audio to be playing over WebSocket' },
        );

        const bargeAt = performance.now();
        await streamSamples(talk, speechLike(1200, { carrierHz: 320 }));
        const flush = await talk.waitForText((json) => json.type === 'flush', {
          fromSeq,
          timeoutMs: 1500,
          description: 'a {"type":"flush"} text message on interruption',
        });
        assert.ok(flush.at - bargeAt <= 500, `flush took ${(flush.at - bargeAt).toFixed(0)} ms`);

        await sendSilenceUntil(talk, () => talk.messages.some((m) => m.seq >= fromSeq && m.kind === 'text' && m.json?.type === 'end'), {
          maxMs: 4000,
        });
        const heard = talk.messages.find((m) => m.seq >= fromSeq && m.kind === 'text' && m.json?.type === 'user' && m.json.text === 'make it four');
        assert.ok(heard, `expected interrupting utterance transcript; ${talk.describe(fromSeq)}`);
        // The new answer can't begin before its words are known, so all sound until then is old.
        const late = talk.binaryMessages(flush.seq).filter((m) => m.seq < heard.seq);
        assert.equal(late.length, 0, `${late.length} frames of the old reply came after the flush message; ${talk.describe(fromSeq)}`);
        const answer = await collectAnswer(talk, { fromSeq: heard.seq, description: 'the answer to the interruption' });
        const [expected, peak] = [fakeSpeechFrequency('Got make it four.'), strongestFromFrames(answer.voicedFrames)];
        assert.ok(Math.abs(peak - expected) <= 25, `the new answer should sound at ${expected} Hz, strongest was ${peak.toFixed(1)} Hz`);
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    await fake.close();
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 6. AI service failures.
// ---------------------------------------------------------------------------

async function expectFailureThenServerAlive(app, talk, flow, label, timeoutMs = 8000) {
  const fromSeq = talk.nextSeq;
  talk.sendJson({ type: 'start', flow, inputs: { today: '12月28日' }, real_calls: false });
  let nudged = false;
  let outcome = null;
  let lastDescribe = '';
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline && !outcome) {
    const msgs = talkMessages(talk, fromSeq);
    if (!nudged && msgs.some((msg) => msg.type === 'listen')) {
      nudged = true;
      talk.sendJson({ type: 'text', text: '2026-12-29に2名でお願いします。' });
    }
    const error = msgs.find((msg) => msg.type === 'error');
    if (error) {
      outcome = { kind: 'error', error, msgs };
      break;
    }
    const end = msgs.find((msg) => msg.type === 'end');
    if (end) {
      outcome = { kind: 'end', end, msgs };
      break;
    }
    if (talk.closed) {
      lastDescribe = talk.describe(fromSeq);
      break;
    }
    await delay(30);
  }
  assert.ok(
    outcome,
    `${label}: expected a {type:"error"} message or the flow's failed way ending in {type:"end"} within ${timeoutMs} ms; ${lastDescribe || talk.describe(fromSeq)}`,
  );
  if (outcome.kind === 'error') {
    assert.equal(typeof outcome.error.text, 'string', `${label}: error text should be a string: ${JSON.stringify(outcome.error)}`);
    assert.ok(outcome.error.text.length > 0, `${label}: error text should not be empty: ${JSON.stringify(outcome.error)}`);
    assert.equal(outcome.error.node, 'ask', `${label}: error should name the model node "ask": ${JSON.stringify(outcome.error)}`);
  } else {
    const spoken = says(outcome.msgs);
    assert.ok(
      spoken.includes('AIに接続できませんでした。') || spoken.includes('失敗しました。'),
      `${label}: the failed way should speak the failure text, spoke ${JSON.stringify(spoken)}`,
    );
    assert.equal(spoken.includes('ご予約を承りました。'), false, `${label}: the successful way must not run: ${JSON.stringify(spoken)}`);
    assert.equal(outcome.msgs.some((msg) => msg.type === 'node' && msg.id === 'saved'), false, `${label}: exit e1 must not be taken`);
  }

  // The studio server lives on: HTTP answers and a fresh model-less talk finishes.
  const flows = await httpJson(new URL('api/flows', app.url).toString());
  assert.equal(flows.status, 200, `${label}: GET /api/flows should still answer 200 after the AI failure, got ${flows.status}`);
  const fresh = await openWebSocket(app.wsUrl, { label: `${label}: fresh talk after failure` });
  try {
    const { fromSeq: freshFrom } = await startTalk(fresh, aliveFlow());
    await fresh.waitForTextType('end', { fromSeq: freshFrom, timeoutMs: 4000, description: `${label}: a fresh model-less talk to reach end after the failure` });
    const spoken = says(talkMessages(fresh, freshFrom));
    assert.ok(spoken.includes('生きています。'), `${label}: fresh talk should speak 生きています。: ${JSON.stringify(spoken)}`);
  } finally {
    await closeQuietly(fresh);
  }
}

test('studio reports an error or takes its failed way when the AI service is down, and stays alive', async () => {
  const dir = makeFlowsDir();
  const deadPort = await getFreePort();
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `http://127.0.0.1:${deadPort}/v1` }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'AI down talk' });
      try {
        await expectFailureThenServerAlive(app, talk, modelFlow(), 'AI down');
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    removeDir(dir);
  }
});

test('studio reports an error or takes its failed way when the AI answers 500, and stays alive', async () => {
  const dir = makeFlowsDir();
  const fake = await startFakeAi();
  fake.chat.push({ error: { status: 500, message: 'fake AI exploded', type: 'server_error' } });
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1` }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'AI 500 talk' });
      try {
        await expectFailureThenServerAlive(app, talk, modelFlow(), 'AI 500');
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    await fake.close();
    removeDir(dir);
  }
});

test('studio reports an error or takes its failed way when the AI cuts a stream in the middle, and stays alive', async () => {
  const dir = makeFlowsDir();
  const fake = await startFakeAi();
  fake.chat.push({ content: 'この返事は途中で切れます', cut: true, cutAfter: 2 });
  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1` }), async (app) => {
      const talk = await openWebSocket(app.wsUrl, { label: 'AI cut stream talk' });
      try {
        await expectFailureThenServerAlive(app, talk, modelFlow(), 'AI cut stream');
      } finally {
        await closeQuietly(talk);
      }
    });
  } finally {
    await fake.close();
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 7. The editor page in a real browser. The DOM ids/labels of the editor were
// not available when these tests were written, so controls are found by
// candidate selectors/visible labels and failures list what the page showed.
// ---------------------------------------------------------------------------

const INSPECTOR_TEXT_SELECTORS = [
  '#inspector textarea',
  '#inspector [data-field="text"]',
  '[data-field="text"]',
  'textarea[name="text"]',
  'textarea[name="node-text"]',
  '#node-text',
  'textarea[aria-label*="文章"]',
  'textarea[aria-label*="セリフ"]',
  '.inspector textarea',
  '.node-inspector textarea',
  'aside textarea',
];

const TRANSCRIPT_SELECTORS = [
  '#transcript',
  '.transcript',
  '[data-role="transcript"]',
  '#talk-log',
  '.talk-log',
  '#chat-log',
  '.chat-log',
  '.messages',
  '#log',
  '[aria-label*="会話"]',
  '[aria-label*="ログ"]',
];

async function pageText(page) {
  return page.evaluate(`(() => {
    const values = [...document.querySelectorAll('input, textarea')].map((el) => el.value || '').join('\\n');
    return ((document.body && document.body.innerText) || '') + '\\n' + values;
  })()`);
}

async function waitEditorReady(page, timeoutMs = 8000) {
  let last = null;
  try {
    return await waitUntil(
      async () => {
        last = await page.evaluate(`(() => {
          const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const clickables = [...document.querySelectorAll('button, [role="button"], [data-add], [data-node-type], [data-action]')].filter(visible);
          const text = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim();
          return { ready: clickables.length > 0 && text.length > 0, clickables: clickables.length, text: text.slice(0, 300) };
        })()`);
        return last.ready ? last : null;
      },
      { timeoutMs, intervalMs: 60, description: 'the studio editor page to have visible controls and text' },
    );
  } catch (err) {
    throw new Error(`${err.message}; last page state: ${JSON.stringify(last)}; console errors: ${JSON.stringify(page.consoleErrors)}; failed requests: ${JSON.stringify(page.failedRequests)}`);
  }
}

const CLICK_PROBE_JS = (selectors, labels) => `(() => {
  const selectors = ${JSON.stringify(selectors)};
  const labels = ${JSON.stringify(labels)};
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const textOf = (el) => ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.value || '')).replace(/\\s+/g, ' ').trim();
  const mark = (el) => { document.querySelectorAll('[data-e2e-target]').forEach((n) => n.removeAttribute('data-e2e-target')); el.setAttribute('data-e2e-target', '1'); return { label: textOf(el).slice(0, 80), tag: el.tagName, id: el.id || '' }; };
  for (const sel of selectors) {
    const els = [...document.querySelectorAll(sel)].filter(visible);
    if (els.length) return { found: true, how: 'selector ' + sel, ...mark(els[0]) };
  }
  const clickables = [...document.querySelectorAll('button, [role="button"], a, label, summary, input[type="button"], input[type="submit"], li, [data-action], [data-add], [data-node-type], [data-type]')].filter(visible);
  for (const wanted of labels) {
    const exact = clickables.find((el) => textOf(el) === wanted);
    if (exact) return { found: true, how: 'label ' + wanted, ...mark(exact) };
    const part = clickables.find((el) => textOf(el).includes(wanted));
    if (part) return { found: true, how: 'label~ ' + wanted, ...mark(part) };
  }
  const available = clickables.map((el) => textOf(el)).filter((t) => t.length > 0).slice(0, 60);
  return { found: false, available, bodyText: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 500) };
})()`;

async function clickAny(page, { selectors = [], labels = [], description }) {
  const probe = await page.evaluate(CLICK_PROBE_JS(selectors, labels));
  if (!probe.found) {
    throw new Error(`${description}: no clickable matched selectors ${JSON.stringify(selectors)} or labels ${JSON.stringify(labels)}; visible clickables: ${JSON.stringify(probe.available)}; body text: ${JSON.stringify(probe.bodyText)}`);
  }
  await page.click('[data-e2e-target="1"]');
  return probe;
}

async function tryClickAny(page, options) {
  try {
    return await clickAny(page, options);
  } catch {
    return null;
  }
}

const FILL_PROBE_JS = (selectors) => `(() => {
  const selectors = ${JSON.stringify(selectors)};
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const mark = (el) => { document.querySelectorAll('[data-e2e-target]').forEach((n) => n.removeAttribute('data-e2e-target')); el.setAttribute('data-e2e-target', '1'); return { tag: el.tagName, id: el.id || '', name: el.getAttribute('name') || '', value: (el.value || '').slice(0, 60) }; };
  for (const sel of selectors) {
    const els = [...document.querySelectorAll(sel)].filter(visible);
    if (els.length) return { found: true, how: 'selector ' + sel, ...mark(els[0]) };
  }
  const fields = [...document.querySelectorAll('input, textarea, [contenteditable="true"]')].filter(visible).map((el) => ({ tag: el.tagName, id: el.id || '', name: el.getAttribute('name') || '', type: el.getAttribute('type') || '', aria: el.getAttribute('aria-label') || '', value: (el.value || '').slice(0, 40) }));
  return { found: false, available: fields };
})()`;

async function fillAny(page, text, { selectors, description }) {
  const probe = await page.evaluate(FILL_PROBE_JS(selectors));
  if (!probe.found) {
    throw new Error(`${description}: no text field matched selectors ${JSON.stringify(selectors)}; visible fields: ${JSON.stringify(probe.available)}`);
  }
  await page.type('[data-e2e-target="1"]', text, { clear: true });
  return probe;
}

async function tryFillAny(page, text, options) {
  try {
    return await fillAny(page, text, options);
  } catch {
    return null;
  }
}

async function textsOnPage(page, texts) {
  return page.evaluate(`(() => {
    const texts = ${JSON.stringify(texts)};
    const dom = ((document.body && document.body.innerText) || '') + '\\n' + ((document.documentElement && document.documentElement.textContent) || '');
    const fields = [...document.querySelectorAll('input, textarea')].map((el) => el.value || '').join('\\n');
    return { all: texts.every((t) => dom.includes(t) || fields.includes(t)), items: texts.map((t) => ({ text: t, inPage: dom.includes(t) || fields.includes(t) })) };
  })()`);
}

async function textCounts(page, texts) {
  return page.evaluate(`(() => {
    const text = (document.body && document.body.innerText) || '';
    return Object.fromEntries(${JSON.stringify(texts)}.map((t) => [t, text.split(t).length - 1]));
  })()`);
}

async function tryConnect(page) {
  const ports = await page.evaluate(`(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const selector = '[data-port], [data-out], [data-in], [data-from], [data-to], [class*="port"], [class*="handle"], [class*="connector"], [class*="socket"], [class*="output"]';
    return [...document.querySelectorAll(selector)].filter(visible).map((el) => ({
      tag: el.tagName, id: el.id || '', cls: String(el.getAttribute('class') || '').slice(0, 80), port: el.getAttribute('data-port'), out: el.getAttribute('data-out'), input: el.getAttribute('data-in'),
      node: (el.closest('[data-node-id], .node, [data-id]')?.textContent || '').replace(/\\s+/g, ' ').slice(0, 40),
    }));
  })()`);
  const sourceSelectors = ['[data-node-id="say"] [data-port="next"]', '.node [data-port="next"]', '[data-port="next"]', '[data-out="next"]', '[data-from="next"]', '.port-out', '.port.out', '[class*="output-port"]', '[class*="port-out"]'];
  const targetSelectors = ['[data-node-id="end"] [data-in]', '[data-node-id="end"] [data-port="in"]', '.node [data-port="in"]', '[data-in]', '[data-port="in"]', '.port-in', '.port.in', '[class*="input-port"]', '[class*="port-in"]'];
  const findOne = (selectors, attr) => page.evaluate(`(() => {
    for (const sel of ${JSON.stringify(selectors)}) {
      const els = [...document.querySelectorAll(sel)].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      if (els.length) { const el = els[0]; document.querySelectorAll('[${attr}]').forEach((n) => n.removeAttribute('${attr}')); el.setAttribute('${attr}', '1'); return { sel, text: (el.textContent || '').slice(0, 20), node: (el.closest('[data-node-id], .node')?.textContent || '').slice(0, 40) }; }
    }
    return null;
  })()`);
  const source = await findOne(sourceSelectors, 'data-e2e-src');
  const target = await findOne(targetSelectors, 'data-e2e-dst');
  if (source && target) {
    await page.drag('[data-e2e-src="1"]', '[data-e2e-dst="1"]');
    return { attempted: true, from: source, to: target, ports };
  }
  return { attempted: false, from: source, to: target, ports };
}

test('studio editor in a browser makes a two-node flow with mouse and keyboard, saves, keeps it after reload, and tries it out by text until end', async () => {
  const dir = makeFlowsDir();
  const shotsDir = process.env.STUDIO_E2E_SHOTS || '';
  const flowName = 'e2e-check';
  try {
    await withApp(() => startStudio({ flowsDir: dir }), async (app) => {
      const browser = await launchBrowser();
      let page = null;
      try {
        page = await browser.open(app.url);
        await waitEditorReady(page);
        // Clear the default template flow with keyboard shortcuts on the canvas.
        await page.click('#canvas');
        await page._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
        await page._send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
        await page._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
        await page._send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });

        await page.type('#flow-name', flowName, { clear: true });

        await page.click('.pal-item[data-type="say"]');
        await page.type('#inspector textarea', 'こんにちは。', { clear: true });
        const sayId = await page.evaluate(`(() => {
          const el = document.querySelector('.node.type-say');
          return el ? el.dataset.id : '';
        })()`);
        assert.ok(sayId, 'say node should appear on the canvas');

        await page.click('.pal-item[data-type="end"]');
        await page.type('#inspector textarea', 'さようなら。', { clear: true });
        const endId = await page.evaluate(`(() => {
          const el = document.querySelector('.node.type-end');
          return el ? el.dataset.id : '';
        })()`);
        assert.ok(endId, 'end node should appear on the canvas');

        // Move the end node slightly right so the drag doesn't cross the say card, then wire next -> end.
        await page.evaluate(`(() => {
          const nodes = typeof flow !== 'undefined' ? flow.nodes : [];
          const say = nodes.find((n) => n.id === ${JSON.stringify(sayId)});
          const end = nodes.find((n) => n.id === ${JSON.stringify(endId)});
          if (say && end) { end.x = say.x + 320; end.y = say.y; renderAll(); }
        })()`);
        await page.drag(`.node[data-id="${sayId}"] .port-dot[data-port="next"]`, `.node[data-id="${endId}"]`);

        // The editor auto-saves (and Ctrl+S triggers flushSave immediately).
        let saved = await waitUntil(
          async () => {
            const list = await httpJson(new URL('api/flows', app.url).toString());
            const entries = Array.isArray(list.json) ? list.json : [];
            const entry = entries.find((item) => item.name === flowName);
            if (!entry) return null;
            const flowRes = await httpJson(new URL(`api/flows/${encodeURIComponent(entry.id)}`, app.url).toString());
            if (!Array.isArray(flowRes.json?.nodes)) return null;
            const s = flowRes.json.nodes.find((n) => n.type === 'say' && n.text === 'こんにちは。');
            const e = flowRes.json.nodes.find((n) => n.type === 'end' && (n.text ?? '') === 'さようなら。');
            const edge = (flowRes.json.edges ?? []).find((x) => x.from === s?.id && x.port === 'next' && x.to === e?.id);
            if (!s || !e || !edge) return null;
            return { entry, flow: flowRes.json };
          },
          { timeoutMs: 5000, intervalMs: 80, description: 'auto-save to write the connected two-node flow to GET /api/flows' },
        );
        assert.ok(saved, 'saved flow should hold both nodes and the connecting edge');

        await page.goto(app.url);
        await waitEditorReady(page);
        await waitUntil(
          async () => (await textsOnPage(page, ['こんにちは。', 'さようなら。'])).all,
          { timeoutMs: 4000, intervalMs: 80, description: 'the reloaded editor to show both saved node texts' },
        );

        await page.click('#try-open');
        await page.click('#try-start');
        await waitUntil(
          async () => {
            const text = await page.evaluate(`document.getElementById('try-chat')?.innerText || ''`);
            const status = await page.evaluate(`document.getElementById('try-status')?.textContent || ''`);
            return text.includes('こんにちは。') && text.includes('さようなら。') && status.includes('終わりました') ? { text, status } : null;
          },
          { timeoutMs: 6000, intervalMs: 80, description: 'the text try-out panel to show both says and finish' },
        );
        if (shotsDir) {
          await page._send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
          await delay(100);
          await page.screenshot(path.join(shotsDir, 'text-light.png'));
          await page._send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
          await delay(100);
          await page.screenshot(path.join(shotsDir, 'text-dark.png'));
        }
        const uncaught = page.consoleErrors.filter((entry) => entry.source === 'exception' || entry.type === 'uncaught' || /uncaught/i.test(entry.text));
        assert.deepEqual(uncaught, [], `editor page had uncaught errors: ${JSON.stringify(uncaught)}`);
      } catch (err) {
        if (page) {
          const state = await page.evaluate(`({ text: ((document.body && document.body.innerText) || '').slice(0, 1500), title: document.title })`).catch(() => null);
          err.message += `\npage at failure: ${JSON.stringify(state)}\nconsole errors: ${JSON.stringify(page.consoleErrors)}\nfailed requests: ${JSON.stringify(page.failedRequests)}`;
        }
        throw err;
      } finally {
        await browser.close().catch(() => {});
      }
    });
  } finally {
    removeDir(dir);
  }
});

test('studio editor in English runs a starter flow by text to its end with no Japanese text', { timeout: 60_000 }, async () => {
  const dir = makeFlowsDir();
  try {
    await withApp(() => startStudio({ flowsDir: dir }), async (app) => {
      const browser = await launchBrowser({ language: 'en-US' });
      let page = null;
      try {
        page = await browser.open(app.url);
        await waitEditorReady(page);
        await page.waitFor('typeof flow !== "undefined" && flow && flow.name === "Clinic booking line" && flow.nodes.length === 22 && !offline', { timeoutMs: 8000, description: 'English clinic template loaded' });
assert.equal(await page.evaluate('navigator.language'), 'en-US');
        await assertNoJapanese(page, 'builder in English');

        await page.click('#try-open');
        await page.waitFor('!document.getElementById("try-panel").hidden');
        await assertNoJapanese(page, 'trial setup');
        await page.click('#try-start');
        await page.waitFor('document.getElementById("try-status").textContent.includes("Your turn")', { timeoutMs: 5000, description: 'trial run reaches listen' });
        await assertNoJapanese(page, 'trial run listening');

        await page.type('#try-text', 'book');
        await page.click('#try-send');
        await page.waitFor('document.querySelectorAll("#try-chat .msg.say").length >= 2 && document.getElementById("try-status").textContent.includes("Your turn")', { timeoutMs: 5000, description: 'clinic booking branch takes the listen step' });
        const chatAfterBook = await page.evaluate('document.getElementById("try-chat").textContent');
        assert.match(chatAfterBook, /What date and time would you like/);
        await assertNoJapanese(page, 'trial run after booking choice');

        await page.type('#try-text', 'December 30 at 10 a.m.');
        await page.click('#try-send');
        await page.waitFor('!document.getElementById("try-call").hidden', { timeoutMs: 5000, description: 'manual call card appears' });
        const callText = await page.evaluate('document.getElementById("try-call").textContent');
        assert.match(callText, /Answer instead of calling the API/);
        assert.match(callText, /http:\/\/localhost:9000\/book/);
        await assertNoJapanese(page, 'trial call card');

        await page.click('#try-call .call-btns button.primary');
        await page.waitFor('document.getElementById("try-status").textContent.includes("Finished")', { timeoutMs: 5000, description: 'trial run reaches end' });
        await assertNoJapanese(page, 'trial end');
        const chat = await page.evaluate('document.getElementById("try-chat").textContent');
        assert.match(chat, /Your booking number is/);
        assert.match(chat, /The conversation ended/);
        assert.equal(chat.includes('キャンセル'), false);
        const uncaught = page.consoleErrors.filter((entry) => entry.source === 'exception' || entry.type === 'uncaught' || /uncaught/i.test(entry.text));
        assert.deepEqual(uncaught, [], `English editor page had uncaught errors: ${JSON.stringify(uncaught)}`);
      } catch (err) {
        if (page) {
          const state = await page.evaluate(`({ text: ((document.body && document.body.innerText) || '').slice(0, 1500), title: document.title })`).catch(() => null);
          err.message += `\npage at failure: ${JSON.stringify(state)}\nconsole errors: ${JSON.stringify(page.consoleErrors)}\nfailed requests: ${JSON.stringify(page.failedRequests)}`;
        }
        throw err;
      } finally {
        await browser.close().catch(() => {});
      }
    });
  } finally {
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 8. Chrome WebRTC voice conversation with a fake microphone and fake AI.
// ---------------------------------------------------------------------------

/** Runs in the page: neither side hears of a UDP address of the other, as if the network blocked UDP. */
function dropUdp() {
  const page = RTCPeerConnection.prototype;
  const withoutUdp = ({ type, sdp }) => ({ type, sdp: sdp.replaceAll(/a=candidate:\S+ \d+ udp .*\r\n/gi, '') });
  const set = page.setRemoteDescription;
  page.setRemoteDescription = function only(answer) { return set.call(this, withoutUdp(answer)); };
  const local = Object.getOwnPropertyDescriptor(page, 'localDescription').get;
  Object.defineProperty(page, 'localDescription', { get() { const offer = local.call(this); return offer && withoutUdp(offer); } });
}

/** Runs in the page: how much audio has come in, and by which way. */
async function callStats() {
  if (typeof voice === 'undefined' || !voice.pc) return { packets: 0, lost: 0, state: 'none' };
  const stats = [...(await voice.pc.getStats()).values()];
  const inbound = stats.filter((s) => s.type === 'inbound-rtp' && s.kind === 'audio');
  const pair = stats.find((s) => s.id === stats.find((t) => t.type === 'transport')?.selectedCandidatePairId);
  return {
    packets: inbound.reduce((sum, s) => sum + (s.packetsReceived ?? 0), 0),
    lost: inbound.reduce((sum, s) => sum + (s.packetsLost ?? 0), 0),
    state: voice.pc.connectionState,
    protocol: stats.find((s) => s.id === pair?.remoteCandidateId)?.protocol,
  };
}

for (const protocol of ['udp', 'tcp']) test(`studio voice try-out in Chrome over WebRTC (${protocol}) hears fake mic speech, answers through fake AI, displays both sides and receives audio packets`, async () => {
  const dir = makeFlowsDir();
  const shotsDir = process.env.STUDIO_E2E_SHOTS || '';
  const fake = await startFakeAi();
  const apiKey = 'sk-studio-secret-e2e-webrtc';
  const callerText = '今日の予約をお願いします';
  const answerText = 'ご予約を承ります。';
  const flow = voiceFlow(answerText);
  // On a busy computer the call may start too late for the words, so the microphone says them again and
  // the flow and the test wait for that.
  flow.nodes.find((node) => node.id === 'listen1').silence_ms = 30_000;
  const micDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-studio-mic-'));
  const wavPath = path.join(micDir, 'caller.wav');
  const rate = 48000;
  const leadSamples = silence(800, { sampleRate: rate });
  const speechSamples = speechLike(1500, { sampleRate: rate, amplitude: 0.55 });
  const tailSamples = silence(7000, { sampleRate: rate });
  const micData = new Float32Array(leadSamples.length + speechSamples.length + tailSamples.length);
  micData.set(leadSamples, 0);
  micData.set(speechSamples, leadSamples.length);
  micData.set(tailSamples, leadSamples.length + speechSamples.length);
  fs.writeFileSync(wavPath, encodeWav(micData, { sampleRate: rate }));

  fake.transcriptions.push(callerText);
  fake.chat.push((body) => {
    const call = toolCallForExit(body, { port: 'e1', label: '答えた', description: '答え終わった', values: {} });
    return { content: answerText, tool_calls: [call.toolCall], fragmentSize: 4 };
  });

  try {
    await withApp(() => startStudio({ flowsDir: dir, aiUrl: `${fake.url}/v1`, apiKey, tcpPort: protocol === 'tcp' ? 0 : undefined }), async (app) => {
      const saved = await httpJson(new URL('api/flows/webrtc-voice', app.url).toString(), { method: 'PUT', body: flow });
      assert.equal(saved.status, 200);
      const browser = await launchBrowser({ fakeAudioFile: wavPath, fakeAudioLoops: true });
      let page = null;
      try {
        page = await browser.open(app.url);
        await waitEditorReady(page);
        await waitUntil(
          async () => {
            const val = await page.evaluate(`document.getElementById('flows-select')?.value || ''`);
            return val === 'webrtc-voice';
          },
          { timeoutMs: 4000, intervalMs: 60, description: 'saved webrtc-voice flow to load in the editor' },
        );

        if (protocol === 'tcp') await page.evaluate(`(${dropUdp})()`);
        await page.click('#try-open');
        await page.click('#try-start');
        await waitUntil(
          async () => {
            const status = await page.evaluate(`document.getElementById('try-status')?.textContent || ''`);
            return status.includes('あなたの番です');
          },
          { timeoutMs: 5000, intervalMs: 60, description: 'try-out panel to reach listen state' },
        );

        const micClickedAt = performance.now();
        await page.click('#try-mic');
        const speechEndedAtApprox = micClickedAt + 800 + 1500;

        await waitUntil(
          async () => {
            const btn = await page.evaluate(`document.getElementById('try-mic')?.textContent || ''`);
            const st = await page.evaluate(`typeof voice !== 'undefined' && voice.pc ? voice.pc.connectionState : ''`);
            return btn === '通話を終える' && st === 'connected';
          },
          { timeoutMs: 12_000, intervalMs: 60, description: 'WebRTC call to connect in Chrome' },
        );

        const gotTx = await waitUntil(
          () => (fake.transcriptionRequests.length > 0 ? performance.now() : null),
          { timeoutMs: 20_000, intervalMs: 40, description: 'studio to send caller audio to /audio/transcriptions' },
        );
        const gotSpeech = await waitUntil(
          () => (fake.speechRequests.length > 0 ? performance.now() : null),
          { timeoutMs: 10_000, intervalMs: 30, description: 'studio to send answer text to /audio/speech' },
        );

        const firstAudioAt = await waitUntil(
          async () => {
            const stats = await page.evaluate(`(${callStats})()`);
            return stats.packets > 0 ? { at: performance.now(), ...stats } : null;
          },
          { timeoutMs: 10_000, intervalMs: 25, description: 'Chrome WebRTC inbound-rtp to receive answer audio packets' },
        );

        await waitUntil(
          async () => {
            const chat = await page.evaluate(`document.getElementById('try-chat')?.innerText || ''`);
            const stats = await page.evaluate(`(${callStats})()`);
            return chat.includes(callerText) && chat.includes(answerText) && stats.packets >= 10 ? { chat, stats } : null;
          },
          { timeoutMs: 8000, intervalMs: 50, description: 'try-out chat to display both caller and agent text and receive >= 10 audio packets' },
        );

        const finalStats = await page.evaluate(`(${callStats})()`);

        const delayFromEndMs = firstAudioAt.at - speechEndedAtApprox;
        console.log(
          `[webrtc e2e] tx_at=+${(gotTx - micClickedAt).toFixed(0)}ms, ` +
          `tts_at=+${(gotSpeech - micClickedAt).toFixed(0)}ms, ` +
          `first_rtp_at=+${(firstAudioAt.at - micClickedAt).toFixed(0)}ms, ` +
          `delay_from_word_end=${delayFromEndMs.toFixed(0)}ms, ` +
          `packets=${finalStats.packets}, lost=${finalStats.lost}, state=${finalStats.state}`,
        );

        assert.equal(finalStats.protocol, protocol);
        assert.ok(firstAudioAt.packets > 0, `expected inbound audio packets over WebRTC, got ${JSON.stringify(firstAudioAt)}`);
        assert.ok(fake.transcriptionRequests.length >= 1);
        assert.ok(fake.chatRequests.length >= 1);
        assert.ok(fake.speechRequests.length >= 1);
        assert.equal(fake.speechRequests.map((r) => r.json.input).join(''), answerText);

        if (shotsDir) {
          await page._send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
          await delay(100);
          await page.screenshot(path.join(shotsDir, 'voice-light.png'));
          await page._send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
          await delay(100);
          await page.screenshot(path.join(shotsDir, 'voice-dark.png'));
        }

        const uncaught = page.consoleErrors.filter((entry) => entry.source === 'exception' || entry.type === 'uncaught' || /uncaught/i.test(entry.text));
        assert.deepEqual(uncaught, [], `WebRTC voice page had uncaught errors: ${JSON.stringify(uncaught)}`);
      } catch (err) {
        if (page) {
          const state = await page.evaluate(`({
            chat: (document.getElementById('try-chat')?.innerText || '').slice(0, 800),
            status: document.getElementById('try-status')?.textContent || '',
            voiceState: document.getElementById('try-voice-state')?.textContent || '',
            micBtn: document.getElementById('try-mic')?.textContent || '',
            pcState: typeof voice !== 'undefined' && voice.pc ? voice.pc.connectionState : 'none',
          })`).catch(() => null);
          err.message += `\nvoice state at failure: ${JSON.stringify(state)}\nconsole errors: ${JSON.stringify(page.consoleErrors)}\nfailed requests: ${JSON.stringify(page.failedRequests)}`;
        }
        throw err;
      } finally {
        await browser.close().catch(() => {});
      }
    });
  } finally {
    await fake.close();
    removeDir(micDir);
    removeDir(dir);
  }
});
