// Drives the studio editor page in headless Chrome against a small in-memory stand-in for
// apps/studio (flows API, /api/talk scripted over WebSocket, /api/offer answering 503):
//   node --test tools/e2e/editor.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page exactly as editor_html() returns it from lib/studio/editor_page.blood.
function readEditorPage() {
  const src = fs.readFileSync(path.join(root, 'lib/studio/editor_page.blood'), 'utf8');
  const open = 'r#####"';
  const a = src.indexOf(open);
  const b = src.lastIndexOf('"#####');
  assert.ok(a >= 0 && b > a, 'editor_page.blood holds the generated raw string');
  return src.slice(a + open.length, b);
}

function wsFrame(text, opcode = 1) {
  const payload = Buffer.from(text, 'utf8');
  let head;
  if (payload.length < 126) head = Buffer.from([0x80 | opcode, payload.length]);
  else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(payload.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([head, payload]);
}

async function startStudioStandIn(html, hooks = {}) {
  const flows = new Map();
  const puts = [];
  const offers = [];
  const wsMessages = [];
  let sockets = 0;

  function attachTalk(socket, japanese) {
    const send = (obj) => socket.write(wsFrame(JSON.stringify(obj)));
    let buf = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        let mask = null;
        if (masked) { if (buf.length < off + 4) return; mask = buf.slice(off, off + 4); off += 4; }
        if (buf.length < off + len) return;
        const data = Buffer.from(buf.slice(off, off + len));
        if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        buf = buf.slice(off + len);
        if (opcode === 8) { try { socket.write(wsFrame('', 8)); } catch { /* closed */ } socket.end(); return; }
        if (opcode === 9) { socket.write(wsFrame(data.toString('utf8'), 10)); continue; }
        if (opcode !== 1) continue;
        let msg;
        try { msg = JSON.parse(data.toString('utf8')); } catch { continue; }
        wsMessages.push(msg);
        if (msg.type === 'start') {
          const nodes = msg.flow?.nodes ?? [];
          const say = nodes.find((n) => n.type === 'say');
          const listen = nodes.find((n) => n.type === 'listen');
          send({ type: 'session', id: 'S-test-1' });
          send({ type: 'node', id: msg.flow?.start || '' });
          if (say) send({ type: 'say', text: japanese ? 'お電話ありがとうございます。' : 'Thank you for calling.' });
          send({ type: 'node', id: listen ? listen.id : (nodes[0]?.id || '') });
          send({ type: 'listen' });
        } else if (msg.type === 'text') {
          send({ type: 'user', text: msg.text });
          send({ type: 'variables', values: { wish: msg.text } });
          send({ type: 'say', text: japanese ? '承りました。' : 'Understood.' });
          send({ type: 'end' });
        }
      }
    });
  }

  const json = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/flows') {
      return json(res, 200, [...flows.values()].map((f) => ({ id: f.__id, name: f.name })));
    }
    const m = /^\/api\/flows\/(.+)$/.exec(url.pathname);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (req.method === 'GET') {
        if (hooks.onGet) {
          const handled = await hooks.onGet(id, flows, res, json);
          if (handled) return;
        }
        if (!flows.has(id)) return json(res, 404, { error: 'not found' });
        return json(res, 200, flows.get(id));
      }
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks).toString('utf8');
        const flow = JSON.parse(body);
        flow.__id = id;
        const idx = puts.length;
        puts.push({ idx, id, flow, body });
        if (hooks.onPut) {
          const handled = await hooks.onPut(idx, id, flow, flows, res, json);
          if (handled) return;
        }
        flows.set(id, flow);
        return json(res, 200, { problems: [] });
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/offer') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      offers.push({ session: req.headers['x-session'] || '', contentType: req.headers['content-type'] || '', sdp: Buffer.concat(chunks).toString('utf8') });
      return json(res, 503, { error: 'no WebRTC here' });
    }
    json(res, 404, { error: 'not found' });
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key || req.url !== '/api/talk') { socket.destroy(); return; }
    sockets += 1;
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const lang = String(req.headers['accept-language'] || '').split(',')[0].trim().toLowerCase().split('-')[0];
    attachTalk(socket, lang === 'ja');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    flows, puts, offers, wsMessages, sockets: () => sockets,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

// ---- real mouse and key helpers over the page's CDP session ----

async function dragMouse(page, x1, y1, x2, y2, steps = 8) {
  const send = (type, x, y, buttons) => page._send('Input.dispatchMouseEvent', {
    type, x: Math.round(x), y: Math.round(y),
    button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1,
  });
  await send('mouseMoved', x1, y1, 0);
  await send('mousePressed', x1, y1, 1);
  for (let i = 1; i <= steps; i++) {
    await send('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, 1);
    await delay(12);
  }
  await send('mouseReleased', x2, y2, 0);
  await delay(70);
}

async function pressMod(page, key, { shift = false } = {}) {
  const vk = { z: 90, y: 89, a: 65, c: 67, v: 86 }[key];
  const modifiers = 2 | (shift ? 8 : 0);
  const base = { key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await page._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await page._send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await delay(90);
}

async function pressKey(page, key, code, vk) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await page._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await page._send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await delay(45);
}

async function box(page, selector) {
  return page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
}

// Pick an option of a <select> with real arrow keys.
async function chooseSelect(page, selector, value) {
  const info = await page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); if (!s) return null; s.focus(); const idx = Array.from(s.options).findIndex((o) => o.value === ${JSON.stringify(value)}); return { idx, cur: s.selectedIndex }; })()`);
  assert.ok(info, 'select exists: ' + selector);
  assert.ok(info.idx >= 0, 'option exists: ' + value);
  const key = info.idx > info.cur ? 'ArrowDown' : 'ArrowUp';
  const vk = key === 'ArrowDown' ? 40 : 38;
  for (let i = 0; i < Math.abs(info.idx - info.cur); i++) {
    await pressKey(page, key, key, vk);
  }
  const now = await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  assert.equal(now, value, 'select ' + selector + ' picked ' + value);
}

// Drag a card by its header so its top-left corner lands on flow coordinates (tx, ty).
async function dragNodeTo(page, id, tx, ty) {
  const p = await page.evaluate(`(() => { const n = nodeById(flow, ${JSON.stringify(id)}); const r = document.querySelector('#nodes .node[data-id="${id}"] .node-head').getBoundingClientRect(); return { x: n.x, y: n.y, k: view.k, sx: r.left + 200 * view.k, sy: r.top + 14 * view.k }; })()`);
  await dragMouse(page, p.sx, p.sy, p.sx + (tx - p.x) * p.k, p.sy + (ty - p.y) * p.k, 6);
}

function wholeNumberOffender(flow) {
  for (const n of flow.nodes) {
    for (const key of ['x', 'y', 'silence_ms', 'max_turns', 'timeout_ms']) {
      if (key in n && !Number.isInteger(n[key])) return `${n.id}.${key} = ${n[key]}`;
    }
  }
  return '';
}

test('the editor page works in a real browser', { timeout: 60_000 }, async (t) => {
  const html = readEditorPage();
  const srv = await startStudioStandIn(html);
  const browser = await launchBrowser({ windowSize: { width: 1280, height: 800 } });
  try {
    const page = await browser.open(srv.url);
    const saved = () => page.waitFor('typeof flow !== "undefined" && flow && !offline && saveTimer === 0 && document.getElementById("save-state").textContent.startsWith("保存しました")', { timeoutMs: 8000, description: 'flow saved' });
    const topName = () => page.evaluate('document.getElementById("flow-name").value');
    const switchTo = async (id, name) => {
      await page.evaluate(`(() => { const s = document.getElementById('flows-select'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await page.waitFor(`typeof flow !== "undefined" && flow && currentId === ${JSON.stringify(id)} && flow.name === ${JSON.stringify(name)} && !offline`, { description: 'opened ' + name });
    };

    await page.waitFor('typeof flow !== "undefined" && flow && flow.nodes.length === 22 && !offline', { timeoutMs: 8000, description: 'clinic template loaded' });
    await saved();
    const clinicId = await page.evaluate('currentId');

    await t.test('starts with the clinic template and its name in the top field', async () => {
      assert.equal(await page.evaluate('flow.name'), '診療所の予約電話');
      assert.equal(await topName(), '診療所の予約電話');
      assert.equal(await page.evaluate('flow.start'), 'hello');
      assert.equal(await page.evaluate('document.querySelectorAll("#nodes .node").length'), 22);
      assert.equal(await page.evaluate('document.getElementById("save-state").textContent'), '保存しました');
      assert.equal(srv.flows.size, 1);
      assert.equal(srv.flows.get(clinicId).name, '診療所の予約電話');
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('the name bar follows edits, undo and another flow', async () => {
      const nameField = '#inspector-body .field[data-node=""][data-field="name"] input';
      await page.type(nameField, '予約の受付', { clear: true });
      await page.waitFor('flow.name === "予約の受付"');
      assert.equal(await topName(), '予約の受付');
      await pressMod(page, 'z');
      await page.waitFor('flow.name === "診療所の予約電話"');
      assert.equal(await topName(), '診療所の予約電話');
      await saved();

      await page.type('#flow-name', '診療所の予約', { clear: true });
      await page.waitFor('flow.name === "診療所の予約"');
      assert.equal(await page.evaluate('document.querySelector("#inspector-body .field[data-node=\\"\\"][data-field=\\"name\\"] input").value'), '診療所の予約');
      await saved();

      await page.click('#btn-new');
      await page.waitForSelector('#template-dialog[open]', { timeoutMs: 3000 });
      await page.click('.tpl-card[data-template="shop"]');
      await page.waitFor('currentId !== ' + JSON.stringify(clinicId) + ' && flow.name === "お店の営業時間の案内" && !document.getElementById("template-dialog").open');
      await saved();
      assert.equal(await topName(), 'お店の営業時間の案内');

      await switchTo(clinicId, '診療所の予約');
      assert.equal(await topName(), '診療所の予約');
      assert.deepEqual(page.consoleErrors, []);
    });

    const shopId = [...srv.flows.values()].find((f) => f.name === 'お店の営業時間の案内').__id;

    await t.test('a model exit variable named exit is refused on the page', async () => {
      await switchTo(shopId, 'お店の営業時間の案内');
      await page.click('#nodes .node[data-id="guide"] .node-head');
      await page.waitFor('sel.has("guide")');
      await page.click('#inspector-body .block[data-port="e1"] .btn.small');
      await page.waitFor('flow.nodes.find((n) => n.id === "guide").exits[0].variables.length === 1');
      await page.type('#inspector-body .block[data-port="e1"] .row3 input', 'exit');
      const problem = await page.waitFor('problemList.find((p) => p.text.includes("exit"))', { description: 'exit variable problem' });
      assert.match(problem.text, /exit/);
      assert.equal(problem.severity, 'error');
      assert.ok(await page.evaluate('document.querySelector("#inspector-body .block[data-port=\\"e1\\"]").classList.contains("has-error")'));
      assert.ok(await page.evaluate('!document.getElementById("problems-btn").hidden'));
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('全体を表示 keeps every card inside the canvas and never zooms above 100%', async () => {
      await switchTo(clinicId, '診療所の予約');
      const opened = await page.evaluate('view.k');
      assert.ok(opened >= 0.8, `a big flow opens at a readable size, got ${opened}`);
      const fit = async (label) => {
        await page.click('#zoom-fit');
        await delay(90);
        const got = await page.evaluate(`(() => {
          const c = document.getElementById('canvas').getBoundingClientRect();
          let worst = Infinity;
          const out = [];
          for (const el of document.querySelectorAll('#nodes .node')) {
            const r = el.getBoundingClientRect();
            const m = Math.min(r.left - c.left, c.right - r.right, r.top - c.top, c.bottom - r.bottom);
            worst = Math.min(worst, m);
            if (m < 30) out.push(el.dataset.id + ':' + Math.round(m));
          }
          return { k: view.k, worst, out };
        })()`);
        assert.deepEqual(got.out, [], label + ': every card stays 30 px inside the canvas');
        assert.ok(got.k <= 1.0000001, label + ': fit zoom is at most 100%');
        assert.ok(got.worst >= 30, label + ': margin ' + got.worst);
        return got;
      };
      const big = await fit('clinic');
      assert.ok(big.k < 0.6, 'the clinic flow fits small: ' + big.k);
      assert.equal(await page.evaluate('document.getElementById("zoom-label").textContent'), Math.round(big.k * 100) + '%');
      for (let i = 0; i < 7; i++) await page.click('#zoom-in');
      assert.ok((await page.evaluate('view.k')) > 1, 'zoomed in past 100%');
      const again = await fit('clinic after zooming in');
      assert.ok(Math.abs(again.k - big.k) < 0.002, 'the same fit each time');
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('dragging below 100% and typing 1.5 seconds save whole numbers', async () => {
      const k = await page.evaluate('view.k');
      assert.ok(k > 0.1 && k < 0.6, 'the fit zoom is not 100%: ' + k);
      const before = await page.evaluate('({ x: flow.nodes.find((n) => n.id === "hello").x, y: flow.nodes.find((n) => n.id === "hello").y })');
      const head = await box(page, '#nodes .node[data-id="hello"] .node-head');
      await dragMouse(page, head.x + head.w * 0.5, head.cy, head.x + head.w * 0.5 + 24, head.cy + 13);
      const moved = await page.evaluate('({ x: flow.nodes.find((n) => n.id === "hello").x, y: flow.nodes.find((n) => n.id === "hello").y })');
      assert.ok(moved.x !== before.x || moved.y !== before.y, 'the drag moved the node');
      assert.ok(Number.isInteger(moved.x) && Number.isInteger(moved.y), `dragged position is whole: ${moved.x}, ${moved.y}`);

      await page.click('#nodes .node[data-id="book_when"] .node-head');
      await page.waitFor('sel.has("book_when")');
      await page.type('#inspector-body .field[data-field="silence_ms"] input', '1.5', { clear: true });
      await page.waitFor('flow.nodes.find((n) => n.id === "book_when").silence_ms === 1500');
      await page.waitFor('!isDirty() && saveTimer === 0 && saveInFlight > 0', { timeoutMs: 6000, description: 'autosave after numbers' });
      const put = srv.puts[srv.puts.length - 1];
      assert.equal(put.flow.__id, clinicId);
      assert.equal(wholeNumberOffender(put.flow), '');
      assert.equal(put.flow.nodes.find((n) => n.id === 'book_when').silence_ms, 1500);
      const savedHello = put.flow.nodes.find((n) => n.id === 'hello');
      assert.equal(savedHello.x, moved.x);
      assert.equal(savedHello.y, moved.y);
      assert.deepEqual(page.consoleErrors, []);
    });

    // ---- one flow with all six node types, built by palette clicks, edits and drags ----
    let sixId = '';
    const ids = {};
    await t.test('every node type can be added, edited, connected by mouse and by select, undone and redone', async () => {
      await page.click('#btn-new');
      await page.waitForSelector('#template-dialog[open]', { timeoutMs: 3000 });
      await page.click('.tpl-card[data-template="clinic"]');
      await page.waitFor('currentId !== ' + JSON.stringify(clinicId) + ' && flow.name === "診療所の予約電話" && !document.getElementById("template-dialog").open');
      await saved();
      sixId = await page.evaluate('currentId');

      // Empty the canvas with Ctrl+A and Delete.
      const canvas = await box(page, '#canvas');
      await page.evaluate('document.getElementById("canvas").focus()');
      await pressMod(page, 'a');
      await page.waitFor('sel.size === 22');
      await pressKey(page, 'Delete', 'Delete', 46);
      await page.waitFor('flow.nodes.length === 0 && flow.edges.length === 0');
      await page.type('#flow-name', '六つのノード', { clear: true });
      await page.waitFor('flow.name === "六つのノード"');
      await page.click('#zoom-fit');
      await delay(90);
      assert.equal(await page.evaluate('view.k'), 1, 'an empty canvas fits at 100%');
      assert.ok(await page.evaluate('!document.getElementById("empty-hint").hidden'));

      // Add all six types from the palette and move each card to its place.
      const places = {
        say: [-240, -230], listen: [10, -240], model: [260, -240],
        branch: [-240, 20], call: [10, 20], end: [260, 40],
      };
      for (const type of ['say', 'listen', 'model', 'branch', 'call', 'end']) {
        const count = await page.evaluate('flow.nodes.length');
        await page.click(`.pal-item[data-type="${type}"]`);
        await page.waitFor(`flow.nodes.length === ${count + 1} && sel.size === 1 && flow.nodes[${count}].type === "${type}"`);
        const id = await page.evaluate(`flow.nodes[${count}].id`);
        ids[type] = id;
        await dragNodeTo(page, id, places[type][0], places[type][1]);
        await delay(40);
        assert.equal(await page.evaluate(`nodeById(flow, "${id}").x`), places[type][0], type + ' x after drag');
        assert.equal(await page.evaluate(`nodeById(flow, "${id}").y`), places[type][1], type + ' y after drag');
      }
      assert.deepEqual(Object.keys(ids).sort(), ['branch', 'call', 'end', 'listen', 'model', 'say']);
      assert.equal(await page.evaluate('new Set(flow.nodes.map((n) => n.id)).size'), 6, 'ids are unique');

      // Edit one field of each type.
      await page.click(`#nodes .node[data-id="${ids.say}"] .node-head`);
      await page.waitFor(`sel.has("${ids.say}")`);
      await page.type('#inspector-body .field[data-field="title"] input', 'あいさつ', { clear: true });
      await page.type('#inspector-body .field[data-field="text"] textarea', 'こんにちは。');
      await page.click(`#nodes .node[data-id="${ids.listen}"] .node-head`);
      await page.waitFor(`sel.has("${ids.listen}")`);
      await page.type('#inspector-body .field[data-field="variable"] input', 'wish');
      await page.click(`#nodes .node[data-id="${ids.model}"] .node-head`);
      await page.waitFor(`sel.has("${ids.model}")`);
      await page.type('#inspector-body .field[data-field="instructions"] textarea', '案内する');
      await page.click(`#nodes .node[data-id="${ids.branch}"] .node-head`);
      await page.waitFor(`sel.has("${ids.branch}")`);
      await page.type('#inspector-body .block[data-port="c1"] .fbox input', '予約');
      await page.click(`#nodes .node[data-id="${ids.call}"] .node-head`);
      await page.waitFor(`sel.has("${ids.call}")`);
      await page.type('#inspector-body .field[data-field="url"] input', 'http://localhost:9000/book');
      await page.click(`#nodes .node[data-id="${ids.end}"] .node-head`);
      await page.waitFor(`sel.has("${ids.end}")`);
      await page.type('#inspector-body .field[data-field="text"] textarea', 'ありがとうございました。');
      const edited = await page.evaluate(`({
        title: nodeById(flow, "${ids.say}").title, text: nodeById(flow, "${ids.say}").text,
        variable: nodeById(flow, "${ids.listen}").variable, instructions: nodeById(flow, "${ids.model}").instructions,
        label: nodeById(flow, "${ids.branch}").cases[0].label, url: nodeById(flow, "${ids.call}").url,
        end: nodeById(flow, "${ids.end}").text,
      })`);
      assert.deepEqual(edited, {
        title: 'あいさつ', text: 'こんにちは。', variable: 'wish', instructions: '案内する',
        label: '予約', url: 'http://localhost:9000/book', end: 'ありがとうございました。',
      });

      // Connect by mouse: drag the say node's 次へ handle onto the listen card.
      const handle = await box(page, `#nodes .node[data-id="${ids.say}"] .port-dot[data-port="next"]`);
      const listenCard = await box(page, `#nodes .node[data-id="${ids.listen}"]`);
      await dragMouse(page, handle.cx, handle.cy, listenCard.x + 90, listenCard.y + 60, 10);
      await page.waitFor('flow.edges.length === 1', { timeoutMs: 3000, description: 'edge from dragging a handle' });
      assert.deepEqual(await page.evaluate('flow.edges[0]'), { from: ids.say, port: 'next', to: ids.listen });

      // Connect by the target select: listen.next -> end.
      await page.click(`#nodes .node[data-id="${ids.listen}"] .node-head`);
      await page.waitFor(`sel.has("${ids.listen}")`);
      await chooseSelect(page, '#inspector-body select[data-target="next"]', ids.end);
      await page.waitFor('flow.edges.length === 2 && flow.edges[1].from === "' + ids.listen + '" && flow.edges[1].to === "' + ids.end + '"');
      await saved();
      assert.equal(srv.flows.get(sixId).edges.length, 2);

      // Undo and redo the select-made edge, from the keyboard, while the select keeps focus.
      await pressMod(page, 'z');
      await page.waitFor('flow.edges.length === 1 && !flow.edges.some((e) => e.from === "' + ids.listen + '")');
      await pressMod(page, 'z', { shift: true });
      await page.waitFor('flow.edges.length === 2 && flow.edges.some((e) => e.from === "' + ids.listen + '" && e.to === "' + ids.end + '")');

      // Undo and redo a typed edit: typing in one field is one step.
      await page.click(`#nodes .node[data-id="${ids.say}"] .node-head`);
      await page.waitFor(`sel.has("${ids.say}")`);
      await page.type('#inspector-body .field[data-field="title"] input', '2');
      await page.waitFor(`nodeById(flow, "${ids.say}").title === "あいさつ2"`);
      await pressMod(page, 'z');
      await page.waitFor(`nodeById(flow, "${ids.say}").title === "あいさつ"`);
      await pressMod(page, 'z', { shift: true });
      await page.waitFor(`nodeById(flow, "${ids.say}").title === "あいさつ2"`);
      await pressMod(page, 'z');
      await page.waitFor(`nodeById(flow, "${ids.say}").title === "あいさつ"`);
      await saved();

      const stored = [...srv.flows.values()].find((f) => f.__id === sixId);
      assert.equal(stored.name, '六つのノード');
      assert.equal(stored.nodes.length, 6);
      assert.equal(stored.edges.length, 2);
      assert.equal(wholeNumberOffender(stored), '');
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('save, reload: the same flow is there', async () => {
      await page._send('Page.reload');
      await delay(200);
      await page.waitFor('document.readyState === "complete"', { timeoutMs: 5000 });
      await page.waitFor('typeof flow !== "undefined" && flow && !offline && flow.name === "六つのノード" && flow.nodes.length === 6', { timeoutMs: 8000, description: 'flow restored after reload' });
      await saved();
      assert.equal(await page.evaluate('currentId'), sixId);
      assert.equal(await topName(), '六つのノード');
      assert.deepEqual(await page.evaluate('flow.edges.map((e) => [e.from, e.port, e.to]).sort()'), [
        [ids.listen, 'next', ids.end],
        [ids.say, 'next', ids.listen],
      ].sort());
      assert.equal(await page.evaluate('nodeById(flow, "' + ids.say + '").text'), 'こんにちは。');
      assert.equal(await page.evaluate('nodeById(flow, "' + ids.call + '").url'), 'http://localhost:9000/book');
      assert.equal(await page.evaluate('nodeById(flow, "' + ids.end + '").text'), 'ありがとうございました。');
      assert.equal(await page.evaluate('document.querySelectorAll("#nodes .node").length'), 6);
      assert.equal(await page.evaluate('document.querySelectorAll("#edge-layer .edge").length'), 2);
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('試す opens, sends start, and draws what /api/talk answers', async () => {
      // The runnable flow with the example input; the six-node flow above still has open exits.
      await switchTo(clinicId, '診療所の予約');
      await page.click('#try-open');
      await page.waitFor('!document.getElementById("try-panel").hidden');
      assert.ok(await page.evaluate('!document.getElementById("try-start").hidden && !document.getElementById("try-inputs").hidden'));
      assert.equal(await page.evaluate('document.querySelector("#try-inputs input").value'), '12月28日', 'inputs are prefilled with their examples');
      await page.type('#try-inputs input', '12月29日', { clear: true });
      const before = srv.wsMessages.length;
      await page.click('#try-start');
      await page.waitFor(`document.querySelectorAll('#try-chat .msg.say').length === 1 && document.querySelectorAll('#try-chat .msg').length > 0`, { timeoutMs: 5000, description: 'first say bubble' });
      const start = srv.wsMessages.slice(before).find((m) => m.type === 'start');
      assert.ok(start, 'the page sent start over /api/talk');
      assert.equal(start.flow.name, '診療所の予約');
      assert.equal(start.flow.nodes.length, 22);
      assert.deepEqual(start.inputs, { today: '12月29日' });
      assert.equal(start.real_calls, false);
      assert.match(await page.evaluate('document.getElementById("try-chat").textContent'), /お電話ありがとうございます。/);
      assert.match(await page.evaluate('document.getElementById("try-status").textContent'), /あなたの番です/);
      assert.ok(await page.evaluate('document.querySelector(\'#nodes .node[data-id="ask"]\').classList.contains("try-current")'), 'the listen node is highlighted on the canvas');
      assert.ok(await page.evaluate('!document.getElementById("try-input-row").hidden'));

      await page.type('#try-text', '予約したい');
      const typed = await page.evaluate('document.getElementById("try-text").value');
      assert.equal(typed, '予約したい');
      await page.click('#try-send');
      await page.waitFor(`Array.from(document.querySelectorAll('#try-chat .msg.say .msg-body')).some((el) => el.textContent === '承りました。')`, { timeoutMs: 4000, description: 'scripted answer drawn' });
      await page.waitFor('document.getElementById("try-status").textContent.includes("終わりました")', { timeoutMs: 4000 });
      const chat = await page.evaluate('document.getElementById("try-chat").textContent');
      assert.match(chat, /あなた/);
      assert.match(chat, /予約したい/);
      assert.match(chat, /承りました。/);
      assert.match(chat, /会話を終えました/);
      assert.match(await page.evaluate('document.getElementById("try-vars").textContent'), /\{\{wish\}\}/);
      assert.match(await page.evaluate('document.getElementById("try-vars").textContent'), /予約したい/);
      assert.deepEqual(srv.wsMessages.filter((m) => m.type === 'text').pop(), { type: 'text', text: '予約したい' });
      assert.ok(await page.evaluate('!document.getElementById("try-again").hidden'), 'もう一度試す is offered');
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('the microphone button starts a call and stops cleanly when /api/offer answers 503', async () => {
      // Start a fresh run so /api/talk has given a session id.
      await page.click('#try-again');
      await page.waitFor('!document.getElementById("try-setup").hidden && document.getElementById("try-run").hidden');
      await page.click('#try-start');
      await page.waitFor('tryRun.sessionId === "S-test-1" && tryRun.running', { timeoutMs: 5000, description: 'session started' });
      assert.equal(await page.evaluate('document.getElementById("try-mic").textContent'), 'マイクで話す');
      assert.equal(srv.offers.length, 0);
      await page.click('#try-mic');
      // Wait for the page to post the offer (poll the Node array while the page works).
      const deadline = Date.now() + 8000;
      while (srv.offers.length === 0 && Date.now() < deadline) await delay(50);
      assert.equal(srv.offers.length, 1, 'the page posted its offer');
      const offer = srv.offers[0];
      assert.equal(offer.session, 'S-test-1', 'X-Session carries the /api/talk session id');
      assert.match(offer.contentType, /sdp/i);
      assert.match(offer.sdp, /^v=0\r?\n/);
      assert.match(offer.sdp, /m=audio /);
      await page.waitFor('document.getElementById("try-voice-state").textContent.includes("通話を始められませんでした")', { timeoutMs: 5000, description: 'voice failure explained' });
      assert.equal(await page.evaluate('document.getElementById("try-mic").textContent'), 'マイクで話す');
      assert.equal(await page.evaluate('document.getElementById("try-mic").getAttribute("aria-pressed")'), 'false');
      assert.equal(await page.evaluate('voice.active'), false);
      assert.equal(await page.evaluate('voice.pc'), null);
      assert.equal(await page.evaluate('document.getElementById("try-mic").disabled'), false);
      // The stand-in's 503 is logged by the browser as a failed resource; it is the one expected error.
      page.consoleErrors.splice(0, page.consoleErrors.length, ...page.consoleErrors.filter((e) => !(e.source === 'log' && /503/.test(e.text))));
      await page.click('#try-close');
      await page.waitFor('document.getElementById("try-panel").hidden');
      assert.deepEqual(page.consoleErrors, []);
    });

    await t.test('try-out send and silence buttons sit in a normal-height row', async () => {
      await page.click('#try-open');
      await page.waitFor('!document.getElementById("try-panel").hidden');
      await page.click('#try-start');
      await page.waitFor('!document.getElementById("try-input-row").hidden', { timeoutMs: 5000 });
      const checkRow = async (label) => {
        const m = await page.evaluate(`(() => {
          const row = document.getElementById('try-input-row');
          const inp = document.getElementById('try-text').getBoundingClientRect();
          const send = document.getElementById('try-send').getBoundingClientRect();
          const sil = document.getElementById('try-silence').getBoundingClientRect();
          return {
            dir: getComputedStyle(row).flexDirection,
            inpH: inp.height, sendH: send.height, silH: sil.height,
            sameRow: send.left >= inp.right - 2 && sil.left >= send.right - 2,
          };
        })()`);
        assert.equal(m.dir, 'row', label + ': flex-direction');
        assert.ok(m.sameRow, label + ': input and buttons on one row: ' + JSON.stringify(m));
        assert.ok(m.sendH <= 36 && m.silH <= 36, label + ': button heights normal: ' + JSON.stringify(m));
      };
      await checkRow('desktop');
      await page._send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await delay(80);
      await checkRow('phone');
      await page._send('Emulation.clearDeviceMetricsOverride');
      await page.click('#try-close');
      await page.waitFor('document.getElementById("try-panel").hidden');
    });

    await t.test('undo and redo work after a field exceeded 8000 characters', async () => {
      await switchTo(shopId, 'お店の営業時間の案内');
      const got = await page.evaluate(`(() => {
        const n = flow.nodes.find((x) => x.type === 'say');
        const orig = n.text;
        histBefore(flow, null);
        n.text = 'a'.repeat(8001);
        histBefore(flow, 'other');
        n.text = 'a'.repeat(8002);
        const undone = doUndo();
        const afterUndo = n.id && nodeById(flow, n.id).text.length;
        const redone = doRedo();
        const afterRedo = nodeById(flow, n.id).text.length;
        doUndo();
        doUndo();
        return { undone, afterUndo, redone, afterRedo, restored: nodeById(flow, n.id).text === orig };
      })()`);
      assert.equal(got.undone, true);
      assert.equal(got.afterUndo, 8001);
      assert.equal(got.redone, true);
      assert.equal(got.afterRedo, 8002);
      assert.equal(got.restored, true);
      await saved();
    });

    await t.test('no prototype keys in node types, branch tests, or call save paths', async () => {
      const got = await page.evaluate(`(() => {
        let typeAccepted = false;
        try {
          normalizeFlow({ version: 1, name: 'x', start: 'a', nodes: [{ id: 'a', type: 'toString' }], edges: [] });
          typeAccepted = true;
        } catch (e) {}
        const bf = normalizeFlow({
          version: 1, name: 'x', start: 'b',
          nodes: [{ id: 'b', type: 'branch', cases: [{ port: 'c1', variable: 'v', test: 'constructor', values: ['1'] }] }],
          edges: [{ from: 'b', port: 'c1', to: 'b' }, { from: 'b', port: 'else', to: 'b' }],
        });
        const bfProbs = localProblems(bf);
        delete Object.prototype.polluted;
        defaultCallBody({ save: [{ variable: 'x', path: '__proto__.polluted' }] });
        const leaked = ({}).polluted;
        delete Object.prototype.polluted;
        return {
          typeAccepted,
          testErr: bfProbs.some((p) => p.severity === 'error' && p.port === 'c1'),
          leaked,
        };
      })()`);
      assert.equal(got.typeAccepted, false);
      assert.equal(got.testErr, true);
      assert.equal(got.leaked, undefined);
    });

    await t.test('checks match the library rules and never hide local errors under server warnings', async () => {
      const got = await page.evaluate(`(() => {
        const cycle = localProblems(normalizeFlow({
          version: 1, name: 'c', start: 'a',
          nodes: [{ id: 'a', type: 'say', text: 'hi' }, { id: 'b', type: 'say', text: 'yo' }],
          edges: [{ from: 'a', port: 'next', to: 'b' }, { from: 'b', port: 'next', to: 'a' }],
        }));
        const tmpl = localProblems(normalizeFlow({
          version: 1, name: 't', start: 'a',
          nodes: [{ id: 'a', type: 'end', text: 'hi {{missing}} {{ wish }} {{open' }],
          edges: [],
        }));
        const sci = localProblems(normalizeFlow({
          version: 1, name: 's', start: 'b',
          nodes: [{ id: 'b', type: 'branch', cases: [
            { port: 'c1', variable: 'v', test: 'less', values: ['1e5'] },
            { port: 'c2', variable: 'v', test: 'less', values: ['1.'] },
            { port: 'c3', variable: 'v', test: 'less', values: ['.5'] },
          ] }],
          edges: [{ from: 'b', port: 'c1', to: 'b' }, { from: 'b', port: 'c2', to: 'b' }, { from: 'b', port: 'c3', to: 'b' }, { from: 'b', port: 'else', to: 'b' }],
        }));
        const badCall = localProblems(normalizeFlow({
          version: 1, name: 'bc', start: 'c',
          nodes: [{ id: 'c', type: 'call', method: '   ', url: 'http://example.test/\\r\\nX:1', headers: [], body: '', save: [{ variable: 'x', path: 'a..b' }] }],
          edges: [],
        }));
        const hdrFlow = normalizeFlow({
          version: 1, name: 'h', start: 'c',
          inputs: [{ name: 'tok', example: 'abc' }],
          nodes: [{ id: 'c', type: 'call', method: 'GET', url: 'http://example.test/', headers: [{ name: 'Authorization', value: 'Bearer {{tok}}' }], body: '', save: [] }],
          edges: [],
        });
        const rep = variableReport(hdrFlow);
        const dup = normalizeFlow({
          version: 1, name: 'r', start: 'ghost',
          nodes: [{ id: 'b', type: 'branch', cases: [
            { port: 'c1', variable: 'v', test: 'bogus', values: ['1'] },
            { port: 'c1', variable: 'v', test: 'exists', values: [] },
            { port: 'else', variable: 'v', test: 'exists', values: [] },
          ] }],
          edges: [],
        });
        const dupProbs = localProblems(dup);
        const emojiFlow = normalizeFlow({
          version: 1, name: 'em', start: 'e',
          nodes: [{ id: 'e', type: 'end', text: '😀'.repeat(4001) }],
          edges: [],
        });
        let tooMany = false;
        try {
          normalizeFlow({
            version: 1, name: 'm', start: 'b',
            nodes: [{ id: 'b', type: 'branch', cases: [{ port: 'c1', variable: 'v', test: 'equals', values: Array(101).fill('a') }] }],
            edges: [],
          });
        } catch (e) { tooMany = true; }
        let v0Ok = false;
        try { normalizeFlow({ version: 0, name: 'v', start: '', nodes: [], edges: [] }); v0Ok = true; } catch (e) {}
        let vNullOk = false;
        try { normalizeFlow({ version: null, name: 'v', start: '', nodes: [], edges: [] }); vNullOk = true; } catch (e) {}
        const merged = mergeProblems(
          [{ node: 'a', field: 'text', port: '', text: 'local err', severity: 'error' }],
          [{ node: 'a', field: 'text', port: '', text: 'server warn', severity: 'warning' }],
        );
        const huge = serializeFlow({ version: 1, name: 'h', inputs: [], start: 'l', nodes: [{ id: 'l', type: 'listen', title: '', x: 0, y: 0, variable: 'w', silence_ms: 1e25 }], edges: [] });
        return {
          cycleErr: cycle.some((p) => p.severity === 'error' && p.text.includes('輪')),
          missingVarErr: tmpl.some((p) => p.severity === 'error' && p.text.includes('missing')),
          spaceVarErr: tmpl.some((p) => p.severity === 'error' && p.text.includes('wish')),
          unclosedErr: tmpl.some((p) => p.severity === 'error' && p.text.includes('閉じる')),
          sciValErr: sci.some((p) => p.severity === 'error' && p.field === 'values'),
          methodErr: badCall.some((p) => p.severity === 'error' && p.field === 'method'),
          urlCtrlErr: badCall.some((p) => p.severity === 'error' && p.field === 'url'),
          pathErr: badCall.some((p) => p.severity === 'error' && p.field === 'save'),
          hdrTokUses: rep.find((x) => x.name === 'tok')?.uses.length,
          keptStart: dup.start,
          keptDupPort: dup.nodes[0].cases[1].port,
          keptTest: dup.nodes[0].cases[0].test,
          dupPortErr: dupProbs.some((p) => p.severity === 'error' && p.text.includes('重なって')),
          reservedErr: dupProbs.some((p) => p.severity === 'error' && p.text.includes('else')),
          badTestErr: dupProbs.some((p) => p.severity === 'error' && p.port === 'c1' && p.text.includes('比べ方')),
          emojiLen: emojiFlow.nodes[0].text.length,
          tooMany, v0Ok, vNullOk,
          localErrKept: merged.some((p) => p.severity === 'error'),
          hugeHasSci: /e\\+/i.test(huge),
        };
      })()`);
      assert.equal(got.cycleErr, true);
      assert.equal(got.missingVarErr, true);
      assert.equal(got.spaceVarErr, true);
      assert.equal(got.unclosedErr, true);
      assert.equal(got.sciValErr, false);
      assert.equal(got.methodErr, true);
      assert.equal(got.urlCtrlErr, true);
      assert.equal(got.pathErr, true);
      assert.equal(got.hdrTokUses, 1);
      assert.equal(got.keptStart, 'ghost');
      assert.equal(got.keptDupPort, 'c1');
      assert.equal(got.keptTest, 'bogus');
      assert.equal(got.dupPortErr, true);
      assert.equal(got.reservedErr, true);
      assert.equal(got.badTestErr, true);
      assert.equal(got.emojiLen, 8002);
      assert.equal(got.tooMany, true);
      assert.equal(got.v0Ok, false);
      assert.equal(got.vNullOk, false);
      assert.equal(got.localErrKept, true);
      assert.equal(got.hugeHasSci, false);
    });

    await t.test('MAX_EDGES is enforced, call-ok-body label points at textarea, and edits clear stale serverProblems', async () => {
      const got = await page.evaluate(`(() => {
        serverProblems = [{ node: '', field: 'name', port: '', text: 'STALE', severity: 'error' }];
        afterContentEdit();
        const staleLeft = serverProblems.length;

        const savedEdges = flow.edges;
        flow.edges = Array.from({ length: MAX_EDGES }, (_, i) => ({ from: 'x' + i, port: 'next', to: 'y' }));
        const added = setEdge('extra', 'next', 'target');
        flow.edges = savedEdges;

        showCallCard({ method: 'POST', url: 'http://example.test/', body: '{}' });
        const lab = document.querySelector('#try-call label');
        return { staleLeft, added, labFor: lab ? lab.htmlFor : '' };
      })()`);
      assert.equal(got.staleLeft, 0);
      assert.equal(got.added, false);
      assert.equal(got.labFor, 'call-ok-body');
      await saved();
    });

    await t.test('closing the page leaves no errors', async () => {
      assert.deepEqual(page.consoleErrors, []);
    });
  } finally {
    await browser.close();
    await srv.close();
  }
});

const JAPANESE_RE = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

test('the editor page in English shows no Japanese text in any panel', { timeout: 60_000 }, async (t) => {
  const html = readEditorPage();
  const srv = await startStudioStandIn(html);
  const browser = await launchBrowser({ windowSize: { width: 1280, height: 800 }, language: 'en-US' });
  try {
    const page = await browser.open(srv.url);
    const noJapanese = async (label) => {
      const got = await page.evaluate(`(() => {
        const re = /[\\u3000-\\u30ff\\u4e00-\\u9fff\\uff00-\\uffef]/;
        const found = [];
        if (re.test(document.title)) found.push('title: ' + document.title);
        const skip = { SCRIPT: true, STYLE: true };
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
          const p = node.parentNode;
          if (p && skip[p.tagName]) continue;
          if (re.test(node.nodeValue || '')) found.push('text: ' + node.nodeValue.trim().slice(0, 120));
        }
        for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
          for (const attr of ['title', 'aria-label', 'placeholder']) {
            if (el.hasAttribute(attr) && re.test(el.getAttribute(attr))) found.push(attr + ': ' + el.getAttribute(attr));
          }
        }
        for (const el of document.querySelectorAll('input, textarea')) {
          if (re.test(el.value || '')) found.push('value: ' + el.value.slice(0, 120));
        }
        return { lang: document.documentElement.lang, found };
      })()`);
      assert.equal(got.lang, 'en', label + ': html lang');
      assert.deepEqual(got.found, [], label + ': Japanese text found');
    };
    const clickInspectorButton = (text) => page.evaluate(`(() => {
      const b = [...document.querySelectorAll('#inspector-body button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
      if (!b) return false;
      b.click();
      return true;
    })()`);

    await page.waitFor('typeof flow !== "undefined" && flow && flow.nodes.length === 22 && !offline', { timeoutMs: 8000, description: 'English clinic template loaded' });
    assert.equal(await page.evaluate('navigator.language'), 'en-US');
    assert.equal(await page.evaluate('flow.name'), 'Clinic booking line');
    await noJapanese('initial flow');

    const templates = [
      ['clinic', 'Clinic booking line'],
      ['shop', 'Shop hours information'],
      ['reminder', 'Appointment reminder call'],
    ];
    for (const [key, name] of templates) {
      const beforeId = await page.evaluate('currentId');
      await page.click('#btn-new');
      await page.waitForSelector('#template-dialog[open]', { timeoutMs: 3000 });
      await noJapanese('template dialog for ' + key);
      assert.equal(await page.evaluate('document.querySelectorAll("#template-list .tpl-card").length'), 3);
      await page.click(`.tpl-card[data-template="${key}"]`);
      await page.waitFor(`!document.getElementById("template-dialog").open && currentId !== ${JSON.stringify(beforeId)} && flow.name === ${JSON.stringify(name)} && flow.nodes.length > 3`, { timeoutMs: 10_000, description: 'opened template ' + key });
      await noJapanese('template ' + key);
    }

    const beforeNodeTests = await page.evaluate('currentId');
    await page.click('#btn-new');
    await page.waitForSelector('#template-dialog[open]', { timeoutMs: 3000 });
    await page.click('.tpl-card[data-template="clinic"]');
    await page.waitFor(`!document.getElementById("template-dialog").open && currentId !== ${JSON.stringify(beforeNodeTests)} && flow.name === "Clinic booking line"`, { timeoutMs: 10_000, description: 'clinic template for node tests' });
    await page.click('#canvas');
    await page.evaluate('document.getElementById("canvas").focus()');
    await pressMod(page, 'a');
    await page.waitFor('sel.size === 22');
    await pressKey(page, 'Delete', 'Delete', 46);
    await page.waitFor('flow.nodes.length === 0 && flow.edges.length === 0');
    await noJapanese('empty flow');

    const ids = {};
    for (const type of ['say', 'listen', 'model', 'branch', 'call', 'end']) {
      const before = await page.evaluate('flow.nodes.length');
      await page.click(`.pal-item[data-type="${type}"]`);
      await page.waitFor(`flow.nodes.length === ${before + 1} && sel.size === 1 && flow.nodes[${before}].type === "${type}"`);
      ids[type] = await page.evaluate('Array.from(sel)[0]');
      await noJapanese('node settings for ' + type);
    }

    await page.click(`#nodes .node[data-id="${ids.model}"] .node-head`);
    await page.waitFor(`sel.has("${ids.model}")`);
    assert.equal(await clickInspectorButton('Add exit'), true);
    await noJapanese('model with two exits');
    assert.equal(await clickInspectorButton('Add variable'), true);
    await noJapanese('model with an exit variable');

    await page.click(`#nodes .node[data-id="${ids.branch}"] .node-head`);
    await page.waitFor(`sel.has("${ids.branch}")`);
    assert.equal(await clickInspectorButton('Add condition'), true);
    await noJapanese('branch with two conditions');
    assert.equal(await clickInspectorButton('Add value'), true);
    await noJapanese('branch with an extra value');

    await page.click(`#nodes .node[data-id="${ids.call}"] .node-head`);
    await page.waitFor(`sel.has("${ids.call}")`);
    assert.equal(await clickInspectorButton('Add header'), true);
    await noJapanese('call with a header');
    assert.equal(await clickInspectorButton('Add saved variable'), true);
    await noJapanese('call with a saved variable');

    await page.click(`#nodes .node[data-id="${ids.say}"] .node-head`);
    await page.waitFor(`sel.has("${ids.say}")`);
    await chooseSelect(page, '#inspector-body select[data-target="next"]', ids.listen);
    await page.waitFor('flow.edges.length === 1');
    await page.evaluate(`(() => { selectEdge(edgeKey(${JSON.stringify(ids.say)}, 'next')); })()`);
    await page.waitFor('document.querySelector("#inspector-body .insp-type") && document.querySelector("#inspector-body .insp-type").textContent === "Edge"');
    await noJapanese('edge settings');
    await page.evaluate(`(() => { sel.clear(); sel.add(${JSON.stringify(ids.say)}); sel.add(${JSON.stringify(ids.listen)}); selEdge = null; syncSelClasses(); selectionChanged(); })()`);
    await page.waitFor('document.querySelector("#inspector-body .insp-type") && document.querySelector("#inspector-body .insp-type").textContent.includes("nodes selected")');
    await noJapanese('several selected nodes');
    await page.evaluate('clearSelection()');
    await page.waitFor('document.querySelector("#inspector-body .insp-type") && document.querySelector("#inspector-body .insp-type").textContent === "Flow settings"');
    await noJapanese('flow settings');

    await page.waitFor('!document.getElementById("problems-btn").hidden', { timeoutMs: 3000 });
    await page.click('#problems-btn');
    await page.waitFor('!document.getElementById("problems-panel").hidden');
    await noJapanese('problems list');
    await page.click('#problems-btn');

    await page.click('#btn-import');
    await page.waitForSelector('#import-dialog[open]', { timeoutMs: 3000 });
    await noJapanese('import dialog');
    await page.click('#import-run');
    await page.waitFor('document.getElementById("import-error").textContent.length > 0');
    await noJapanese('import error');
    await page.click('#import-dialog [data-close]');
    await page.waitFor('!document.getElementById("import-dialog").open');

    await page.click('#btn-export');
    await page.waitForSelector('#export-dialog[open]', { timeoutMs: 3000 });
    await noJapanese('export dialog');
    await page.click('#export-dialog [data-close]');
    await page.waitFor('!document.getElementById("export-dialog").open');

    const beforeTrial = await page.evaluate('currentId');
    await page.click('#btn-new');
    await page.waitForSelector('#template-dialog[open]', { timeoutMs: 3000 });
    await page.click('.tpl-card[data-template="clinic"]');
    await page.waitFor(`!document.getElementById("template-dialog").open && currentId !== ${JSON.stringify(beforeTrial)} && flow.name === "Clinic booking line" && flow.nodes.length === 22`, { timeoutMs: 10_000, description: 'clinic template for trial run' });
    await page.click('#try-open');
    await page.waitFor('!document.getElementById("try-panel").hidden');
    await noJapanese('trial setup');
    await page.click('#try-start');
    await page.waitFor('document.querySelectorAll("#try-chat .msg.say").length === 1', { timeoutMs: 5000, description: 'first English say' });
    assert.match(await page.evaluate('document.getElementById("try-chat").textContent'), /Thank you for calling\./);
    await noJapanese('trial run listening');
    await page.type('#try-text', 'hello');
    await page.click('#try-send');
    await page.waitFor('document.getElementById("try-status").textContent.includes("Finished")', { timeoutMs: 4000, description: 'trial run finished' });
    await noJapanese('trial run end');
    assert.deepEqual(page.consoleErrors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('save queue, transient 500 recovery, and slow flow switching', { timeout: 30_000 }, async (t) => {
  const html = readEditorPage();
  let holdPut = null;
  let releasePut = null;
  let failPutOnce = false;
  let holdGetId = '';
  let getStarted = null;
  let releaseGet = null;
  let activePuts = 0;
  let maxActivePuts = 0;
  const resetGet = (id) => {
    holdGetId = id;
    releaseGet = null;
    getStarted = new Promise((resolveStarted) => {
      holdGetId = id;
      holdGetNotify = resolveStarted;
    });
  };
  let holdGetNotify = null;
  const getGate = () => new Promise((r) => {
    releaseGet = r;
    if (holdGetNotify) { const fn = holdGetNotify; holdGetNotify = null; fn(); }
  });

  const srv = await startStudioStandIn(html, {
    onPut: async (idx, id, flow, flows, res, json) => {
      activePuts += 1;
      maxActivePuts = Math.max(maxActivePuts, activePuts);
      try {
        if (failPutOnce) {
          failPutOnce = false;
          json(res, 500, { error: 'transient' });
          return true;
        }
        if (holdPut && holdPut(flow)) {
          const wait = holdPut.wait;
          holdPut = null;
          await wait;
          flows.set(id, flow);
          json(res, 200, { problems: [{ node: '', field: 'name', port: '', text: 'STALE_A', severity: 'error' }] });
          return true;
        }
        return false;
      } finally {
        activePuts -= 1;
      }
    },
    onGet: async (id, flows, res, json) => {
      if (holdGetId === id) {
        holdGetId = '';
        await getGate();
        json(res, 200, flows.get(id));
        return true;
      }
      return false;
    },
  });
  const mk = (name) => ({ version: 1, name, inputs: [], start: 'e', nodes: [{ id: 'e', type: 'end', title: 'e', x: 0, y: 0, text: '' }], edges: [] });
  srv.flows.set('a', { ...mk('FlowA'), __id: 'a' });
  srv.flows.set('b', { ...mk('FlowB'), __id: 'b' });
  srv.flows.set('c', { ...mk('FlowC'), __id: 'c' });

  const browser = await launchBrowser({ windowSize: { width: 1280, height: 800 } });
  try {
    const page = await browser.open(srv.url);
    await page.waitFor('typeof flow !== "undefined" && currentId === "a" && !offline');

    await t.test('saves are serialized and an older response never overwrites newer state', async () => {
      const gate = new Promise((r) => { releasePut = r; });
      const predicate = (f) => f.name === 'A';
      predicate.wait = gate;
      holdPut = predicate;

      await page.evaluate(`(() => {
        flow.name = 'A';
        saveFlowNow();
        flow.name = 'B';
        saveFlowNow();
      })()`);
      await delay(100);
      assert.equal(srv.puts.filter((p) => p.flow.name === 'B').length, 0, 'B waits while A is in flight');
      releasePut();
      await page.waitFor('!isDirty() && savedJson !== "" && JSON.parse(savedJson).name === "B" && serverProblems.length === 0', { timeoutMs: 4000 });
      assert.equal(maxActivePuts, 1, 'at most one PUT runs at a time');
      assert.equal(srv.flows.get('a').name, 'B');
    });

    await t.test('a transient HTTP 500 backs up to localStorage, warns, and recovers on next save', async () => {
      failPutOnce = true;
      await page.evaluate(`(async () => {
        flow.name = 'Try1';
        await saveFlowNow();
      })()`);
      const afterFail = await page.evaluate(`({
        offline,
        status: document.getElementById('save-state').textContent,
        bannerHidden: document.getElementById('offline-banner').hidden,
        hasBackup: (localStorage.getItem(LS_KEY) || '').includes('Try1'),
      })`);
      assert.equal(afterFail.offline, false);
      assert.equal(afterFail.bannerHidden, false);
      assert.equal(afterFail.hasBackup, true);

      await page.evaluate(`(async () => {
        flow.name = 'Try2';
        await saveFlowNow();
      })()`);
      await page.waitFor('!isDirty() && document.getElementById("offline-banner").hidden', { timeoutMs: 4000 });
      assert.equal(srv.flows.get('a').name, 'Try2');
    });

    await t.test('a slow switchFlow never overwrites a newer switch', async () => {
      resetGet('b');
      await page.evaluate(`(() => { switchFlow('b'); })()`);
      await getStarted;
      await page.evaluate(`(() => { switchFlow('c'); })()`);
      await page.waitFor('currentId === "c" && flow.name === "FlowC"', { timeoutMs: 4000 });
      releaseGet();
      await delay(150);
      assert.equal(await page.evaluate('currentId'), 'c');
      assert.equal(await page.evaluate('flow.name'), 'FlowC');
    });

    await t.test('edits made while another flow loads are not silently lost', async () => {
      resetGet('b');
      await page.evaluate(`(() => { switchFlow('b'); })()`);
      await getStarted;
      await page.evaluate(`(() => { flow.name = 'EditedDuringLoad'; afterContentEdit(); })()`);
      releaseGet();
      await delay(150);
      assert.equal(await page.evaluate('currentId'), 'c');
      assert.equal(await page.evaluate('flow.name'), 'EditedDuringLoad');
    });
  } finally {
    if (releasePut) releasePut();
    if (releaseGet) releaseGet();
    await browser.close();
    await srv.close();
  }
});
