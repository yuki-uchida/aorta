// Runs the three starter flows and the editor's yes/no branch through the real studio server,
// in English and Japanese, and checks where each sentence leads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openWebSocket, startStudio, withApp } from './apps_helper.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const JS_DIR = path.join(REPO_ROOT, 'lib/studio/editor/js');

function readSources(names) {
  return names.map((name) => fs.readFileSync(path.join(JS_DIR, name), 'utf8')).join('\n');
}

function loadTemplates(language) {
  const source = readSources(['language.js', 'flow.js', 'templates.js']);
  const got = vm.runInNewContext(`${source}\n;({ templates: [templateClinic(), templateShop(), templateReminder()] })`, {
    navigator: { language },
  });
  return got.templates.map((flow) => JSON.parse(JSON.stringify(flow)));
}

function loadYesNoFlow() {
  const source = readSources(['language.js', 'flow.js', 'drag.js', 'settings.js']);
  const context = vm.createContext({ navigator: { language: 'en-US' } });
  vm.runInContext(source, context, { filename: 'editor-settings.js' });
  context.flow = vm.runInContext(`normalizeFlow(${JSON.stringify({
    version: 1, name: 'yes no', inputs: [], start: 'l',
    nodes: [
      { id: 'l', type: 'listen', title: 'Answer', x: 0, y: 0, variable: 'answer', silence_ms: 8000 },
      { id: 'end', type: 'end', title: 'End', x: 600, y: 0, text: 'bye' },
    ],
    edges: [{ from: 'l', port: 'next', to: 'end' }],
  })})`, context);
  context.afterStructure = () => {};
  context.selectOnly = () => {};
  context.notify = () => {};
  vm.runInContext('addYesNoBranch(flow.nodes[0])', context);
  const flow = JSON.parse(JSON.stringify(context.flow));
  const branch = flow.nodes.find((node) => node.type === 'branch');
  assert.ok(branch, 'the yes/no branch was added');
  for (const [port, id, text] of [['c1', 'yes_end', 'yes'], ['c2', 'no_end', 'no']]) {
    flow.nodes.push({ id, type: 'end', title: id, x: 300, y: 100, text });
    flow.edges.push({ from: branch.id, port, to: id });
  }
  return { flow, branch };
}

async function destinationOf(app, flow, text, label) {
  const talk = await openWebSocket(app.wsUrl, { label });
  try {
    const fromSeq = talk.nextSeq;
    talk.sendJson({ type: 'start', flow, inputs: {}, real_calls: false });
    await talk.waitForTextType('session', { fromSeq, timeoutMs: 5000, description: `${label}: session` });
    const listen = await talk.waitForTextType('listen', { fromSeq, timeoutMs: 4000, description: `${label}: listen` });
    talk.sendJson({ type: 'text', text });
    const node = await talk.waitForText(
      (json, msg) => json.type === 'node' && msg.seq > listen.seq,
      { fromSeq, timeoutMs: 4000, description: `${label}: next node after the sentence` },
    );
    return node.json.id;
  } finally {
    await talk.close({ timeoutMs: 800 }).catch(() => {});
  }
}

test('the starter flows lead to the right node for English and Japanese sentences', { timeout: 60_000 }, async () => {
  const en = loadTemplates('en-US');
  const ja = loadTemplates('ja-JP');
  const [clinicEn, shopEn, reminderEn] = en;
  const [clinicJa, shopJa, reminderJa] = ja;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-templates-'));
  try {
    await withApp(() => startStudio({ flowsDir: dir }), async (app) => {
      const cases = [
        [reminderEn, "Yes, I'll be there at noon.", 'thanks', 'reminder en yes at noon'],
        [reminderEn, 'Yes, no problem.', 'thanks', 'reminder en yes no problem'],
        [reminderEn, 'No problem.', 'thanks', 'reminder en no problem'],
        [reminderEn, 'No, sorry.', 'cancel', 'reminder en no sorry'],
        [reminderEn, "I can't make it.", 'cancel', 'reminder en cannot make it'],
        [reminderEn, 'I can’t make it.', 'cancel', 'reminder en curly apostrophe'],
        [reminderEn, 'I’ll be there.', 'thanks', 'reminder en curly apostrophe in yes'],
        [reminderEn, 'Yes. Is there a cancellation fee?', 'thanks', 'reminder en yes with a question'],
        [reminderEn, "I don't know.", 'again', 'reminder en do not know'],
        [reminderEn, "I'm not sure.", 'again', 'reminder en not sure'],
        [reminderJa, 'はい、大丈夫です。', 'thanks', 'reminder ja yes'],
        [reminderJa, 'いいえ、行けません。', 'cancel', 'reminder ja no'],
        [reminderJa, 'うーん、わかりません。', 'again', 'reminder ja unclear'],
        [clinicEn, "I'd like to cancel my booking.", 'cancel_ask', 'clinic en cancel booking'],
        [clinicEn, 'I want to change my booking.', 'move_ask', 'clinic en change booking'],
        [clinicEn, 'I need a cancellation for my appointment.', 'cancel_ask', 'clinic en cancellation'],
        [clinicEn, "I'm calling about changing my appointment.", 'move_ask', 'clinic en changing'],
        [clinicEn, 'I need to make some changes to my appointment.', 'move_ask', 'clinic en changes'],
        [clinicEn, 'Do you take reservations?', 'book_ask', 'clinic en reservations'],
        [clinicEn, "I just moved here and I'd like to book an appointment.", 'book_ask', 'clinic en new in town'],
        [clinicEn, "My last appointment was cancelled, so I'd like to book a new one.", 'book_ask', 'clinic en booking again'],
        [clinicEn, 'Can I remove my appointment?', 'book_ask', 'clinic en remove is not change'],
        [clinicEn, "I'd like an appointment.", 'book_ask', 'clinic en appointment'],
        [clinicJa, '予約をキャンセルしたいです。', 'cancel_ask', 'clinic ja cancel booking'],
        [clinicJa, '予約の日を変更したい。', 'move_ask', 'clinic ja change booking'],
        [clinicJa, '予約を取りたい。', 'book_ask', 'clinic ja booking'],
      ];
      for (const [flow, sentence, expected, label] of cases) {
        const got = await destinationOf(app, flow, sentence, label);
        assert.equal(got, expected, `${label}: ${JSON.stringify(sentence)}`);
      }
      const yesNo = loadYesNoFlow();
      assert.deepEqual(yesNo.branch.cases.map((c) => [c.port, c.label, c.values]), [
        ['c1', 'Yes', ['yes', 'yeah', 'yep', "that's right"]],
        ['c2', 'No', ['no', 'nope']],
      ]);
      const yesNoCases = [
        ['It is broken', 'end'],
        ["I'm not sure", 'end'],
        ["No, that's not ok", 'no_end'],
        ["Yes, that's right.", 'yes_end'],
        ['Nope.', 'no_end'],
      ];
      for (const [sentence, expected] of yesNoCases) {
        const got = await destinationOf(app, yesNo.flow, sentence, 'yes/no: ' + sentence);
        assert.equal(got, expected, `yes/no: ${JSON.stringify(sentence)}`);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('starter flows in both languages use c1.. and e1.. style ports', () => {
  const en = loadTemplates('en-US');
  const ja = loadTemplates('ja-JP');
  const portPattern = /^[ce]\d+$/;
  for (const flow of [...en, ...ja]) {
    for (const node of flow.nodes) {
      if (node.type === 'branch') for (const c of node.cases) assert.match(c.port, portPattern, `${flow.name}: ${c.port}`);
      if (node.type === 'model') for (const e of node.exits) assert.match(e.port, portPattern, `${flow.name}: ${e.port}`);
    }
  }
  assert.deepEqual(en[0].nodes.find((n) => n.type === 'branch').cases.map((c) => c.port), ['c1', 'c2', 'c3']);
  assert.deepEqual(ja[0].nodes.find((n) => n.type === 'branch').cases.map((c) => c.port), ['c1', 'c2', 'c3']);
  assert.deepEqual(en[1].nodes.find((n) => n.type === 'model').exits.map((e) => e.port), ['e1', 'e2']);
  assert.deepEqual(ja[1].nodes.find((n) => n.type === 'model').exits.map((e) => e.port), ['e1', 'e2']);
  assert.deepEqual(en[2].nodes.find((n) => n.type === 'branch').cases.map((c) => c.port), ['c4', 'c2', 'c1', 'c3']);
  assert.deepEqual(ja[2].nodes.find((n) => n.type === 'branch').cases.map((c) => c.port), ['c1', 'c2', 'c3']);
});
