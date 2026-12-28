// The right panel: flow settings when nothing is selected, node settings when one is,
// edge and multi-selection panels otherwise. Every field has a label and a short hint.

let uidSeq = 0;
let inspKeyMem = '';
let inspScrollMem = 0;

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function nodeLabel(n) { return (n.title || L('(no name)', '（名前なし）')) + ' — ' + TYPE_MAP[n.type].name; }

function inp(value, ph, type) {
  const e = document.createElement('input');
  e.className = 'inp';
  if (type) e.type = type;
  e.value = value === undefined || value === null ? '' : String(value);
  if (ph) e.placeholder = ph;
  e.autocomplete = 'off';
  return e;
}

function ta(value, rows, ph) {
  const e = document.createElement('textarea');
  e.className = 'inp area';
  e.rows = rows || 3;
  e.value = value === undefined || value === null ? '' : String(value);
  if (ph) e.placeholder = ph;
  e.spellcheck = false;
  return e;
}

function numInp(value, min, step) {
  const e = inp(value, '', 'number');
  e.min = min;
  e.step = step || 1;
  e.className = 'inp num';
  return e;
}

function selectOf(options, value) {
  const s = document.createElement('select');
  s.className = 'inp sel';
  for (const o of options) {
    const op = document.createElement('option');
    op.value = o.value;
    op.textContent = o.label;
    s.appendChild(op);
  }
  if (value !== undefined && !options.some(function (o) { return o.value === value; })) {
    const op = document.createElement('option');
    op.value = value;
    op.textContent = value === '' ? L('(not connected)', '（つながっていない）') : L(value + ' (not found)', value + '（見つかりません）');
    s.appendChild(op);
  }
  s.value = value === undefined ? '' : value;
  return s;
}

function mkBtn(label, cls, title, onClick) {
  const b = h('button', 'btn' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  if (title) { b.title = title; b.setAttribute('aria-label', title); }
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function labField(label, control, hint, vars) {
  const wrap = h('div', 'fbox');
  const id = 'fld' + (++uidSeq);
  control.id = id;
  wrap.appendChild(h('label', 'flabel', label)).htmlFor = id;
  if (hint) wrap.appendChild(h('div', 'fhint', hint));
  if (vars) {
    control.addEventListener('focus', function () { control.dataset.focused = '1'; });
    const row = h('div', 'var-row');
    row.appendChild(control);
    const b = mkBtn(L('Insert variable', '変数を入れる'), 'var-btn', L('Choose a variable from the list', '使える変数の一覧から選んで入れる'), function () { varPopInsert(control); });
    row.appendChild(b);
    wrap.appendChild(row);
  } else {
    wrap.appendChild(control);
  }
  return wrap;
}

// A field wrapper the problem list can mark: data-node + data-field.
function markField(nodeId, field, control, label, hint, vars) {
  const wrap = labField(label, control, hint, vars);
  wrap.classList.add('field');
  wrap.dataset.node = nodeId;
  wrap.dataset.field = field;
  wrap.appendChild(h('div', 'field-msgs'));
  return wrap;
}

function problemBox(role, nodeId) {
  const b = h('div', 'prob-box');
  if (role === 'flow-problems') b.dataset.role = 'flow-problems';
  else { b.dataset.role = 'node-problems'; b.dataset.node = nodeId; }
  b.hidden = true;
  return b;
}

// Call before changing a text field: typing in one field is one undo step.
function editText(nodeId, key, control, apply, vars) {
  control.addEventListener('input', function () {
    histBefore(flow, (nodeId || 'flow') + '|' + key);
    apply(control.value);
    afterContentEdit();
    if (vars) varPopTyping(control);
  });
}

function editNum(nodeId, key, control, apply) {
  control.addEventListener('input', function () {
    histBefore(flow, (nodeId || 'flow') + '|' + key);
    const v = parseFloat(control.value);
    apply(isFinite(v) ? v : 0);
    afterContentEdit();
  });
}

function clockField(nodeId, obj, key, msKey, label, hint) {
  const c = numInp(Math.round(obj[msKey] / 100) / 10, 0, 0.5);
  editNum(nodeId, key, c, function (v) { obj[msKey] = Math.max(0, Math.round(v * 1000)); });
  c.addEventListener('change', function () { c.value = Math.round(obj[msKey] / 100) / 10; });
  return markField(nodeId, key, c, label, hint, false);
}

// ---- target select shared by every exit ----

function targetSelect(nodeId, port) {
  const cur = edgeFrom(flow, nodeId, port);
  const opts = [{ value: '', label: L('(not connected)', '（つながっていない）') }];
  for (const n of flow.nodes) opts.push({ value: n.id, label: nodeLabel(n) });
  const s = selectOf(opts, cur ? cur.to : '');
  s.setAttribute('aria-label', L('Exit target', '出口の行き先'));
  s.dataset.target = port;
  s.addEventListener('change', function () {
    const old = edgeFrom(flow, nodeId, port);
    if (s.value && !old && !canAddEdge()) { s.value = ''; return; }
    // Arrow keys step through the options; quick steps collapse into one undo entry.
    histBefore(flow, 'target|' + nodeId + '|' + port);
    flow.edges = flow.edges.filter(function (e) { return !(e.from === nodeId && e.port === port); });
    if (s.value) flow.edges.push({ from: nodeId, port: port, to: s.value });
    afterEdgeEdit();
  });
  return s;
}

function portRowFixed(node, p) {
  const row = h('div', 'port-edit');
  row.dataset.node = node.id;
  row.dataset.field = '';
  row.dataset.port = p.port;
  const lab = h('div', 'port-edit-name');
  lab.appendChild(h('span', '', p.label));
  const sel = targetSelect(node.id, p.port);
  lab.appendChild(sel);
  row.appendChild(lab);
  row.appendChild(h('div', 'field-msgs'));
  return row;
}

function blockHead(title, list, idx, onMove, onRemove) {
  const head = h('div', 'block-head');
  head.appendChild(h('span', 'block-title', title));
  const tools = h('div', 'block-tools');
  const up = mkBtn('↑', 'tiny', L('Move up', '上へ移動'), function () { onMove(idx, -1); });
  up.disabled = idx === 0;
  const down = mkBtn('↓', 'tiny', L('Move down', '下へ移動'), function () { onMove(idx, 1); });
  down.disabled = idx === list.length - 1;
  tools.appendChild(up);
  tools.appendChild(down);
  tools.appendChild(mkBtn('×', 'tiny danger', L('Delete', '削除'), function () { onRemove(idx); }));
  head.appendChild(tools);
  return head;
}

// ---- node settings ----

function nodeCommonFields(node) {
  const out = [];
  const title = inp(node.title, L('Example: Greeting', '例: あいさつ'));
  editText(node.id, 'title', title, function (v) { node.title = v; });
  out.push(markField(node.id, 'title', title, L('Node name', 'ノードの名前'), L('Shown as the title on the canvas.', '図の中で見出しになります。'), false));
  return out;
}

function sayFields(node, body) {
  const text = ta(node.text, 4, L('Example: Thank you for calling.', '例: お電話ありがとうございます。'));
  editText(node.id, 'text', text, function (v) { node.text = v; }, true);
  body.appendChild(markField(node.id, 'text', text, L('Text to say', '話す文'), L('Read aloud to the other side. {{variable}} inserts a value.', '相手に読み上げる文です。{{変数}} で値が入ります。'), true));
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = node.barge_in !== false;
  cb.addEventListener('change', function () {
    histBefore(flow, null);
    node.barge_in = cb.checked;
    afterContentEdit();
  });
  const wrap = h('label', 'check-row');
  wrap.appendChild(cb);
  wrap.appendChild(h('span', '', L('Stop when interrupted', '途中で話しかけられたら止まる')));
  const f = h('div', 'field');
  f.dataset.node = node.id;
  f.appendChild(wrap);
  f.appendChild(h('div', 'fhint', L("When off, the other side's words are ignored until the text is finished.", 'オフにすると、話し終えるまで相手の言葉を聞きません。')));
  body.appendChild(f);
}

function listenFields(node, body) {
  const v = inp(node.variable, L('Example: wish', '例: wish'));
  v.classList.add('mono');
  editText(node.id, 'variable', v, function (val) { node.variable = val; });
  body.appendChild(markField(node.id, 'variable', v, L('Variable to store the words', '受け取る変数名'), L('Name of the variable that holds what the other side said.', '相手が話した内容を入れる変数の名前です。'), false));
  body.appendChild(clockField(node.id, node, 'silence_ms', 'silence_ms', L('Wait time (seconds)', '待つ時間（秒）'), L('If the other side is silent for this long, stop waiting.', '相手が黙っていたら、この時間で打ち切ります。')));
  const add = mkBtn(L('Add a yes/no branch after this', 'はい／いいえの分岐を後ろに追加'), 'wide', L('Create a branch that splits the heard words into yes and no', '聞いた言葉を「はい」「いいえ」に分ける分岐を作る'), function () { addYesNoBranch(node); });
  body.appendChild(add);
  body.appendChild(h('div', 'fhint', L('Create a branch that splits only on ways to say yes and no, and connect it after this node.', '「はい」と「いいえ」の言い方だけで振り分ける分岐を作り、このノードの次につなぎます。')));
}

function addYesNoBranch(listen) {
  if (!canAddNode()) return;
  if (!canAddEdge()) return;
  const old = edgeFrom(flow, listen.id, 'next');
  histBefore(flow, null);
  const br = newNode('branch', listen.x + 310, Math.max(0, listen.y - 30), flow.nodes);
  br.title = L('Yes / No', 'はい／いいえ');
  const variable = listen.variable.trim();
  const yesValues = L(['yes', 'yeah', 'yep', "that's right"], ['はい', 'ええ', 'お願いします', '大丈夫']);
  const noValues = L(['no', 'nope'], ['いいえ', 'いや', '違います', 'やめ']);
  br.cases = [
    { port: 'c1', label: L('Yes', 'はい'), variable: variable, test: 'contains', values: yesValues },
    { port: 'c2', label: L('No', 'いいえ'), variable: variable, test: 'contains', values: noValues },
  ];
  flow.nodes.push(br);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === listen.id && e.port === 'next'); });
  flow.edges.push({ from: listen.id, port: 'next', to: br.id });
  if (old && nodeById(flow, old.to)) flow.edges.push({ from: br.id, port: 'else', to: old.to });
  afterStructure();
  selectOnly(br.id);
  notify(L('Added a yes/no branch.', 'はい／いいえの分岐を追加しました。'));
}

function modelFields(node, body) {
  const ins = ta(node.instructions, 6, L('Example: Ask for the date and the number of people. Today is {{today}}.', '例: 日付と人数を聞く。今日は{{today}}。'));
  editText(node.id, 'instructions', ins, function (v) { node.instructions = v; }, true);
  body.appendChild(markField(node.id, 'instructions', ins, L('Instructions for AI', 'AIへの指示'), L('The role and speaking style given to AI. {{variable}} inserts a value.', 'AIに伝える役割と話し方です。{{変数}} で値が入ります。'), true));
  body.appendChild(clockField(node.id, node, 'silence_ms', 'silence_ms', L('End after silence (seconds)', '黙っていたら終える時間（秒）'), L('If the other side is silent for this long, end the conversation and take the Silence exit.', '相手がこの時間黙ると、会話を終えて「黙っていた」の出口に進みます。')));
  const mt = numInp(node.max_turns, 1, 1);
  editNum(node.id, 'max_turns', mt, function (v) { node.max_turns = Math.max(0, Math.round(v)); });
  mt.addEventListener('change', function () { mt.value = node.max_turns; });
  body.appendChild(markField(node.id, 'max_turns', mt, L('Turn limit', 'やりとりの上限'), L('The most turns AI may take. Example: 20', 'AIが聞き返せる回数の上限です。例: 20'), false));

  body.appendChild(h('div', 'sec-title', L('Exits AI chooses', 'AIが選ぶ出口')));
  body.appendChild(h('div', 'fhint', L('AI chooses an exit using the descriptions below.', 'AIは、下の説明を手がかりに出口を選びます。')));
  node.exits.forEach(function (ex, i) {
    const blk = h('div', 'block');
    blk.dataset.node = node.id;
    blk.dataset.field = '';
    blk.dataset.port = ex.port;
    blk.appendChild(blockHead(L('Exit ' + (i + 1), '出口 ' + (i + 1)), node.exits, i, function (idx, dir) { moveItem(node.exits, idx, dir); }, function (idx) { removeExit(node, idx); }));
    const lb = inp(ex.label, L('Example: Got the answer', '例: 聞けた'));
    editText(node.id, 'exit.label.' + ex.port, lb, function (v) { ex.label = v; });
    blk.appendChild(labField(L('Exit name', '出口の名前'), lb, L('Name shown on this exit in the diagram.', '図の中の出口に出す名前です。')));
    const de = ta(ex.description, 2, L('Example: The date and number of people are known', '例: 日付と人数がそろった'));
    editText(node.id, 'exit.desc.' + ex.port, de, function (v) { ex.description = v; });
    blk.appendChild(labField(L('When AI should choose it', 'どんなとき選ぶか'), de, L('A description that helps AI choose this exit.', 'AIがこの出口を選ぶ手がかりになる説明です。')));
    blk.appendChild(h('div', 'sub-title', L('Variables set by this exit', 'この出口で決まる変数')));
    ex.variables.forEach(function (v, vi) {
      const vr = h('div', 'row3');
      const n1 = inp(v.name, L('Name, example: date', '名前 例: date'));
      n1.classList.add('mono');
      editText(node.id, 'exit.var.name.' + ex.port + '.' + vi, n1, function (val) { v.name = val; });
      const n2 = inp(v.description, L('Description, example: Booking date', '説明 例: 予約の日付'));
      editText(node.id, 'exit.var.desc.' + ex.port + '.' + vi, n2, function (val) { v.description = val; });
      vr.appendChild(n1);
      vr.appendChild(n2);
      vr.appendChild(mkBtn('×', 'tiny danger', L('Delete variable', '変数を削除'), function () {
        histBefore(flow, null); ex.variables.splice(vi, 1); afterStructure(); renderInspector();
      }));
      blk.appendChild(vr);
    });
    blk.appendChild(mkBtn(L('Add variable', '変数を追加'), 'small', L('Add a variable set by this exit', 'この出口で決まる変数を増やす'), function () {
      histBefore(flow, null); ex.variables.push({ name: '', description: '' }); afterStructure(); renderInspector();
    }));
    const tg = h('div', 'target-row');
    tg.appendChild(h('span', 'target-lab', L('Target', '行き先')));
    tg.appendChild(targetSelect(node.id, ex.port));
    blk.appendChild(tg);
    blk.appendChild(h('div', 'field-msgs'));
    body.appendChild(blk);
  });
  body.appendChild(mkBtn(L('Add exit', '出口を追加'), 'wide', L('Add an exit AI can choose', 'AIが選ぶ出口を増やす'), function () {
    if (node.exits.length >= 30) { notify(L('A model can have at most 30 exits.', '出口は30個までです。')); return; }
    histBefore(flow, null); node.exits.push(newExit(node)); afterStructure(); renderInspector();
  }));
  body.appendChild(h('div', 'sec-title', L('Fixed exits', '決まった出口')));
  for (const p of [EXIT_SILENCE, EXIT_FAILED]) body.appendChild(portRowFixed(node, p));
}

function removeExit(node, idx) {
  const port = node.exits[idx].port;
  histBefore(flow, null);
  node.exits.splice(idx, 1);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === node.id && e.port === port); });
  afterStructure();
  renderInspector();
}

function moveItem(arr, idx, dir) {
  const j = idx + dir;
  if (j < 0 || j >= arr.length) return;
  histBefore(flow, null);
  const t = arr[idx]; arr[idx] = arr[j]; arr[j] = t;
  afterStructure();
  renderInspector();
}

function branchFields(node, body) {
  body.appendChild(h('div', 'sec-title', L('Conditions checked from top to bottom', '上から順に調べる条件')));
  body.appendChild(h('div', 'fhint', L('Go to the exit of the first condition that matches. If none matches, go to Else.', '最初に合った条件の出口へ進みます。どれにも合わなければ「それ以外」へ進みます。')));
  node.cases.forEach(function (c, i) {
    const blk = h('div', 'block');
    blk.dataset.node = node.id;
    blk.dataset.field = '';
    blk.dataset.port = c.port;
    blk.appendChild(blockHead(L('Condition ' + (i + 1), '条件 ' + (i + 1)), node.cases, i, function (idx, dir) { moveItem(node.cases, idx, dir); }, function (idx) { removeCase(node, idx); }));
    const lb = inp(c.label, L('Example: Booking', '例: 予約'));
    editText(node.id, 'case.label.' + c.port, lb, function (v) { c.label = v; });
    blk.appendChild(labField(L('Condition name', '条件の名前'), lb, L('Name shown on this exit in the diagram.', '図の中の出口に出す名前です。')));
    const test = selectOf(TESTS.map(function (t) { return { value: t.id, label: t.name }; }), c.test);
    test.addEventListener('change', function () {
      histBefore(flow, null);
      c.test = test.value;
      const meta = TEST_MAP[c.test];
      if (meta.values === 'none') c.values = [];
      else if (meta.values === 'one') c.values = [c.values.length ? c.values[0] : ''];
      else if (!c.values.length) c.values = [''];
      afterStructure();
      renderInspector();
    });
    blk.appendChild(labField(L('Comparison', '比べ方'), test, L('How to check whether the value matches this condition.', '値が条件に合うかどうかの調べ方です。')));
    if (c.test !== 'visits') {
      const v = inp(c.variable, L('Example: wish', '例: wish'));
      v.classList.add('mono');
      editText(node.id, 'case.variable.' + c.port, v, function (val) { c.variable = val; });
      blk.appendChild(labField(L('Variable to compare', '比べる変数'), v, L('Name of the variable that holds the value.', '値が入っている変数の名前です。')));
    }
    const meta = TEST_MAP[c.test];
    if (meta.values === 'many') {
      if (c.test === 'contains') blk.appendChild(h('div', 'fhint', L('Latin words and numbers match only as whole words.', '英数字の語は単語の境界でのみ一致します。')));
      blk.appendChild(h('div', 'fhint', L('If any one value matches, this condition matches.', 'どれか1つに当てはまれば、この条件に合います。')));
      c.values.forEach(function (val, vi) {
        const r = h('div', 'row2');
        const inp1 = inp(val, L('Example: Booking', '例: 予約'));
        editText(node.id, 'case.value.' + c.port + '.' + vi, inp1, function (x) { c.values[vi] = x; });
        r.appendChild(inp1);
        const rm = mkBtn('×', 'tiny danger', L('Delete value', '値を削除'), function () {
          histBefore(flow, null); c.values.splice(vi, 1); if (!c.values.length) c.values.push(''); afterStructure(); renderInspector();
        });
        rm.disabled = c.values.length <= 1;
        r.appendChild(rm);
        blk.appendChild(r);
      });
      blk.appendChild(mkBtn(L('Add value', '値を追加'), 'small', L('Add a value to compare', '比べる値を増やす'), function () {
        histBefore(flow, null); c.values.push(''); afterStructure(); renderInspector();
      }));
    } else if (meta.values === 'one') {
      const label = c.test === 'visits' ? L('Count', '回数') : L('Number to compare', '比べる数');
      const hint = c.test === 'visits' ? L('Matches when this node has been reached at least this many times.', 'このノードに来た回数が、この数以上なら合います。') : L('Compare with this number.', 'この数と比べます。');
      const inp1 = inp(c.values.length ? c.values[0] : '', c.test === 'visits' ? L('Example: 3', '例: 3') : L('Example: 5', '例: 5'));
      editText(node.id, 'case.value.' + c.port + '.0', inp1, function (x) { c.values = [x]; });
      blk.appendChild(labField(label, inp1, hint));
    }
    const tg = h('div', 'target-row');
    tg.appendChild(h('span', 'target-lab', L('Target', '行き先')));
    tg.appendChild(targetSelect(node.id, c.port));
    blk.appendChild(tg);
    blk.appendChild(h('div', 'field-msgs'));
    body.appendChild(blk);
  });
  body.appendChild(mkBtn(L('Add condition', '条件を追加'), 'wide', L('Add a condition below', '条件を下に増やす'), function () {
    histBefore(flow, null); node.cases.push(newCase(node.cases)); afterStructure(); renderInspector();
  }));
  body.appendChild(h('div', 'sec-title', L('Fixed exits', '決まった出口')));
  body.appendChild(portRowFixed(node, EXIT_ELSE));
}

function removeCase(node, idx) {
  const port = node.cases[idx].port;
  histBefore(flow, null);
  node.cases.splice(idx, 1);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === node.id && e.port === port); });
  afterStructure();
  renderInspector();
}

function callFields(node, body) {
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  const msel = selectOf(methods.map(function (m) { return { value: m, label: m }; }), node.method || 'POST');
  msel.addEventListener('change', function () {
    histBefore(flow, null); node.method = msel.value; afterContentEdit();
  });
  body.appendChild(markField(node.id, 'method', msel, L('HTTP method', 'HTTPの方法'), L('Usually GET (read) or POST (send).', 'ふつうはGET（取り出す）かPOST（送る）です。'), false));
  const url = inp(node.url, L('Example: http://localhost:9000/book', '例: http://localhost:9000/book'));
  url.classList.add('mono');
  editText(node.id, 'url', url, function (v) { node.url = v; }, true);
  body.appendChild(markField(node.id, 'url', url, 'URL', L('An address starting with http://. {{variable}} is inserted encoded for a URL.', 'http:// で始まる宛先です。{{変数}} はURL用に変換されて入ります。'), true));

  body.appendChild(h('div', 'sec-title', L('Headers', 'ヘッダー')));
  const hdrRows = h('div', 'rows hdr-rows');
  body.appendChild(hdrRows);
  node.headers.forEach(function (hd, i) {
    const r = h('div', 'row3');
    const n1 = inp(hd.name, L('Name, example: Content-Type', '名前 例: Content-Type'));
    editText(node.id, 'hdr.name.' + i, n1, function (v) { hd.name = v; });
    const n2 = inp(hd.value, L('Value, example: application/json', '値 例: application/json'));
    editText(node.id, 'hdr.val.' + i, n2, function (v) { hd.value = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', L('Delete header', 'ヘッダーを削除'), function () {
      histBefore(flow, null); node.headers.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    hdrRows.appendChild(r);
  });
  body.appendChild(mkBtn(L('Add header', 'ヘッダーを追加'), 'small', L('Add a header to send', '送るヘッダーを増やす'), function () {
    histBefore(flow, null); node.headers.push({ name: '', value: '' }); afterContentEdit(); renderInspector();
  }));

  const bd = ta(node.body, 3, L('Example: {"when":"{{when}}"}', '例: {"when":"{{when}}"}'));
  editText(node.id, 'body', bd, function (v) { node.body = v; }, true);
  body.appendChild(markField(node.id, 'body', bd, L('Body to send', '送る本文'), L('JSON and so on. {{variable}} is inserted safely as a string.', 'JSONなど。{{変数}} は文字列として安全に入ります。'), true));
  body.appendChild(clockField(node.id, node, 'timeout_ms', 'timeout_ms', L('Wait time (seconds)', '待つ時間（秒）'), L('If there is no response, stop waiting and take the failed exit.', '応答がないときは失敗として打ち切ります。')));

  body.appendChild(h('div', 'sec-title', L('Variables for the result', '結果を入れる変数')));
  body.appendChild(h('div', 'fhint', L('Values taken from the response JSON go into variables. If the path is empty, the whole body is stored.', '応答のJSONから取り出した値を、変数に入れます。取り出す場所が空なら、本文全体を入れます。')));
  const saveRows = h('div', 'rows save-rows');
  body.appendChild(saveRows);
  node.save.forEach(function (s, i) {
    const r = h('div', 'row3');
    const n1 = inp(s.variable, L('Variable, example: number', '変数 例: number'));
    n1.classList.add('mono');
    editText(node.id, 'save.var.' + i, n1, function (v) { s.variable = v; });
    const n2 = inp(s.path, L('Path, example: booking.id', '取り出す場所 例: booking.id'));
    n2.classList.add('mono');
    editText(node.id, 'save.path.' + i, n2, function (v) { s.path = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', L('Delete saved variable', '保存先を削除'), function () {
      histBefore(flow, null); node.save.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    saveRows.appendChild(r);
  });
  const saveWrap = h('div', 'field');
  saveWrap.dataset.node = node.id;
  saveWrap.dataset.field = 'save';
  saveWrap.appendChild(mkBtn(L('Add saved variable', '保存先を追加'), 'small', L('Add a variable for the result', '結果を入れる変数を増やす'), function () {
    histBefore(flow, null); node.save.push({ variable: '', path: '' }); afterContentEdit(); renderInspector();
  }));
  saveWrap.appendChild(h('div', 'field-msgs'));
  body.appendChild(saveWrap);

  body.appendChild(h('div', 'sec-title', L('Exits', '出口')));
  body.appendChild(portRowFixed(node, EXIT_OK));
  body.appendChild(portRowFixed(node, EXIT_FAILED));
}

function endFields(node, body) {
  const text = ta(node.text, 3, L('Example: Thank you for calling.', '例: それでは、お電話ありがとうございました。'));
  editText(node.id, 'text', text, function (v) { node.text = v; }, true);
  body.appendChild(markField(node.id, 'text', text, L('Text to say at the end', '最後に話す文'), L('If empty, end without saying anything. {{variable}} inserts a value.', '空なら何も言わずに終わります。{{変数}} で値が入ります。'), true));
}

function renderNodeInspector(node, body) {
  const meta = TYPE_MAP[node.type];
  const head = h('div', 'insp-head');
  head.appendChild(iconSvg('ic-' + node.type, 'ico insp-type-icon'));
  const names = h('div', 'insp-head-text');
  names.appendChild(h('div', 'insp-type', meta.name));
  names.appendChild(h('div', 'insp-desc', meta.desc));
  head.appendChild(names);
  body.appendChild(head);

  const actions = h('div', 'insp-actions');
  if (flow.start === node.id) {
    actions.appendChild(h('span', 'start-flag', L('Start node', '開始ノード')));
  } else {
    actions.appendChild(mkBtn(L('Make start', '開始にする'), 'small', L('Make this node the start', 'このノードを開始にする'), function () {
      histBefore(flow, null); flow.start = node.id; afterStructure(); selectionChanged();
    }));
  }
  actions.appendChild(mkBtn(L('Duplicate', '複製'), 'small', L('Duplicate this node', 'このノードを複製'), function () { duplicateSelection(); }));
  actions.appendChild(mkBtn(L('Delete', '削除'), 'small danger', L('Delete this node', 'このノードを削除'), function () { deleteSelection(); }));
  body.appendChild(actions);
  body.appendChild(problemBox('node-problems', node.id));

  for (const f of nodeCommonFields(node)) body.appendChild(f);
  if (node.type === 'say') sayFields(node, body);
  else if (node.type === 'listen') listenFields(node, body);
  else if (node.type === 'model') modelFields(node, body);
  else if (node.type === 'branch') branchFields(node, body);
  else if (node.type === 'call') callFields(node, body);
  else if (node.type === 'end') endFields(node, body);

  if (node.type === 'say' || node.type === 'listen' || node.type === 'call') {
    const sec = h('div', 'sec-title', L('Exit targets', '出口の行き先'));
    body.appendChild(sec);
    body.appendChild(portRowFixed(node, EXIT_NEXT));
    if (node.type === 'listen') body.appendChild(portRowFixed(node, EXIT_SILENCE));
    if (node.type === 'call') body.appendChild(portRowFixed(node, EXIT_FAILED));
  }
}

// ---- flow settings ----

function variableRow(rep) {
  const row = h('div', 'var-item');
  const top = h('div', 'var-top');
  const nm = h('span', 'var-name', '{{' + rep.name + '}}');
  top.appendChild(nm);
  const badges = { input: L('Input from outside', '外から入る値'), missing: L('Not assigned', '代入されていません'), unused: L('Not used', '使われていません'), ok: L('Usable', '使えます') };
  const cls = rep.state === 'missing' ? ' warning' : (rep.state === 'unused' ? ' dim' : '');
  top.appendChild(h('span', 'var-state' + cls, badges[rep.state]));
  row.appendChild(top);
  if (rep.input) row.appendChild(h('div', 'var-line', L('Example: ' + (rep.input.example || '(no example)'), '例: ' + (rep.input.example || '（例なし）'))));
  for (const d of rep.defs) row.appendChild(placeLine(L('Set', '代入'), d));
  for (const u of rep.uses) row.appendChild(placeLine(L('Used', '使用'), u));
  return row;
}

function placeLine(kind, place) {
  const line = h('div', 'var-line');
  line.appendChild(h('span', 'var-kind', L(kind + ': ', kind + '：')));
  const b = mkBtn(place.what, 'place-link', L('Select this node', 'このノードを選ぶ'), function () {
    const n = nodeById(flow, place.node);
    if (n) { selectOnly(n.id); revealNode(n.id); const f = document.querySelector('#inspector-body input, #inspector-body textarea, #inspector-body select'); if (f) f.focus({ preventScroll: true }); }
  });
  line.appendChild(b);
  return line;
}

function renderFlowInspector(body) {
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', L('Flow settings', '流れの設定')));
  head.firstChild.appendChild(h('div', 'insp-desc', L('With nothing selected, these are the flow settings.', '何も選んでいないときは、流れ全体の設定です。')));
  body.appendChild(head);
  body.appendChild(problemBox('flow-problems', ''));

  const name = inp(flow.name, L('Example: Booking desk', '例: 予約の受付'));
  editText('', 'name', name, function (v) { flow.name = v; });
  body.appendChild(markField('', 'name', name, L('Flow name', '流れの名前'), L('The name shown in the saved flows list.', '保存した流れの一覧に出る名前です。'), false));

  const startOpts = [{ value: '', label: L('(not set)', '（決まっていません）') }];
  for (const n of flow.nodes) startOpts.push({ value: n.id, label: nodeLabel(n) });
  const startSel = selectOf(startOpts, flow.start);
  startSel.addEventListener('change', function () {
    histBefore(flow, null); flow.start = startSel.value; afterStructure(); selectionChanged();
  });
  body.appendChild(markField('', 'start', startSel, L('Start node', '開始ノード'), L('The node that runs first when a call comes in.', '電話がかかってきたとき、最初に動くノードです。'), false));

  body.appendChild(h('div', 'sec-title', L('Inputs from outside', '外から入る値')));
  body.appendChild(h('div', 'fhint', L('Values known before the call starts. In a trial run the example is filled in first, and the value can be used as {{name}} like a variable.', '電話を始める前に決まっている値です。試し運転では「例」が最初に入り、変数のように {{名前}} で使えます。')));
  const inputRows = h('div', 'rows input-rows');
  body.appendChild(inputRows);
  flow.inputs.forEach(function (x, i) {
    const r = h('div', 'row3');
    const n1 = inp(x.name, L('Name, example: today', '名前 例: today'));
    n1.classList.add('mono');
    editText('', 'input.name.' + i, n1, function (v) { x.name = v; });
    const n2 = inp(x.example, L('Example value: December 28', '例 例: 12月28日'));
    editText('', 'input.example.' + i, n2, function (v) { x.example = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', L('Delete input', '入力を削除'), function () {
      histBefore(flow, null); flow.inputs.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    inputRows.appendChild(r);
  });
  body.appendChild(mkBtn(L('Add input', '入力を追加'), 'small', L('Add a value from outside', '外から入る値を増やす'), function () {
    histBefore(flow, null); flow.inputs.push(newInput(flow.inputs)); afterContentEdit(); renderInspector();
  }));

  body.appendChild(h('div', 'sec-title', L('Variables', '変数の一覧')));
  body.appendChild(h('div', 'fhint', L('Where each value is set and where it is used.', 'どこで値が入り、どこで使われているかの一覧です。')));
  const reps = variableReport(flow);
  if (!reps.length) body.appendChild(h('div', 'fhint', L('No variables yet. Create one in a Listen node or in an exit of a node handled by AI.', 'まだ変数がありません。「聞く」ノードや「AIに任せる」の出口で作れます。')));
  const list = h('div', 'var-list');
  for (const rep of reps) list.appendChild(variableRow(rep));
  body.appendChild(list);

  body.appendChild(h('div', 'sec-title', L('Flow summary', 'この流れのまとめ')));
  const sum = h('div', 'fhint', L('Nodes: ' + flow.nodes.length + ', edges: ' + flow.edges.length + ', inputs: ' + flow.inputs.length, 'ノード ' + flow.nodes.length + '個 ・ 線 ' + flow.edges.length + '本 ・ 外から入る値 ' + flow.inputs.length + '個'));
  body.appendChild(sum);
  body.appendChild(h('div', 'fhint', L('Click a selected node again to open its settings. Drag the background to pan, Ctrl+wheel to zoom, Shift+drag to select a range.', '選んだノードをもう一度押すと、個別の設定が開きます。ドラッグで背景を移動、Ctrl＋ホイールで拡大・縮小、Shift＋ドラッグで範囲選択です。')));
}

function renderEdgeInspector(body) {
  const key = selEdge;
  let edge = null;
  for (const e of flow.edges) if (edgeKey(e.from, e.port) === key) { edge = e; break; }
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', L('Edge', 'つながり')));
  head.firstChild.appendChild(h('div', 'insp-desc', L('An edge connecting two nodes is selected.', '2つのノードをつなぐ線を選んでいます。')));
  body.appendChild(head);
  if (!edge) { body.appendChild(h('div', 'fhint', L('This edge was not found.', 'この線は見つかりません。'))); return; }
  const from = nodeById(flow, edge.from), to = nodeById(flow, edge.to);
  const p = from ? portsOf(from).find(function (x) { return x.port === edge.port; }) : null;
  const card = h('div', 'edge-card');
  const fromName = from ? (from.title || L('(no name)', '名前なし')) : L('the missing node', '見つからないノード');
  card.appendChild(h('div', 'edge-from', L('Exit "' + (p ? p.label : '?') + '" of ' + fromName, fromName + ' の出口「' + (p ? p.label : '?') + '」')));
  card.appendChild(h('div', 'edge-arrow', '↓'));
  card.appendChild(h('div', 'edge-to', to ? (to.title || L('(no name)', '名前なし')) : L('(target not found)', '（行き先が見つかりません）')));
  body.appendChild(card);
  body.appendChild(mkBtn(L('Delete this edge', 'この線を削除'), 'wide danger', L('Delete the selected edge', '選んだ線を削除'), function () {
    histBefore(flow, null);
    flow.edges = flow.edges.filter(function (e) { return edgeKey(e.from, e.port) !== key; });
    selEdge = null;
    afterStructure();
    selectionChanged();
  }));
  if (from) body.appendChild(mkBtn(L('Open the source node', '元のノードを開く'), 'wide', L('Select the edge source node', '線の元のノードを選ぶ'), function () { selectOnly(from.id); }));
  body.appendChild(h('div', 'fhint', L('You can also delete it with the Delete key. Drag from an exit handle to reconnect and replace this edge.', 'Deleteキーでも削除できます。出口のハンドルからドラッグしてつなぎ直すと、この線は置き換わります。')));
}

function renderMultiInspector(body) {
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', L(sel.size + (sel.size === 1 ? ' node selected' : ' nodes selected'), sel.size + '個のノードを選んでいます')));
  head.firstChild.appendChild(h('div', 'insp-desc', L('Move, duplicate or delete them together.', 'まとめて動かす、複製する、削除することができます。')));
  body.appendChild(head);
  const acts = h('div', 'insp-actions');
  acts.appendChild(mkBtn(L('Duplicate together', 'まとめて複製'), 'small', L('Duplicate the selected nodes together', '選んだノードをまとめて複製'), function () { duplicateSelection(); }));
  acts.appendChild(mkBtn(L('Delete together', 'まとめて削除'), 'small danger', L('Delete the selected nodes together', '選んだノードをまとめて削除'), function () { deleteSelection(); }));
  body.appendChild(acts);
  const list = h('div', 'var-list');
  for (const n of flow.nodes) {
    if (!sel.has(n.id)) continue;
    const r = h('div', 'var-line');
    r.appendChild(mkBtn(nodeLabel(n), 'place-link', L('Select only this node', 'このノードだけを選ぶ'), function () { selectOnly(n.id); revealNode(n.id); }));
    list.appendChild(r);
  }
  body.appendChild(list);
  body.appendChild(h('div', 'fhint', L('Arrow keys move by 10, Shift+arrow keys by 50. Shift+drag adds a range to the selection.', '矢印キーで10ずつ、Shift＋矢印キーで50ずつ動きます。Shift＋ドラッグで範囲を足して選べます。')));
}

function renderInspector() {
  const body = document.getElementById('inspector-body');
  if (!body) return;
  const insp = document.getElementById('inspector');
  const key = sel.size === 1 ? 'n:' + Array.from(sel)[0] : (selEdge ? 'e:' + selEdge : (sel.size > 1 ? 'm' : 'flow'));
  if (key === inspKeyMem) inspScrollMem = insp.scrollTop;
  const sameKey = key === inspKeyMem;
  if (varPop.field && body.contains(varPop.field)) closeVarPop();
  while (body.firstChild) body.removeChild(body.firstChild);
  if (sel.size === 1) {
    const node = nodeById(flow, Array.from(sel)[0]);
    if (node) renderNodeInspector(node, body); else renderFlowInspector(body);
  } else if (sel.size > 1) renderMultiInspector(body);
  else if (selEdge) renderEdgeInspector(body);
  else renderFlowInspector(body);
  inspKeyMem = key;
  insp.scrollTop = sameKey ? inspScrollMem : 0;
  refreshInspectorMarks();
}

// Fill the problem text and colour classes inside the inspector without rebuilding it.
function refreshInspectorMarks() {
  const body = document.getElementById('inspector-body');
  if (!body) return;
  const boxes = body.querySelectorAll('[data-role]');
  for (const box of boxes) {
    const role = box.dataset.role;
    let ps;
    if (role === 'node-problems') {
      const id = box.dataset.node;
      ps = problemList.filter(function (p) { return p.node === id && !p.field && !p.port; });
    } else {
      ps = problemList.filter(function (p) { return p.node === '' && !p.field && !p.port; });
    }
    box.hidden = !ps.length;
    box.className = 'prob-box' + (worstSeverity(ps) === 'error' ? ' error' : (ps.length ? ' warning' : ''));
    while (box.firstChild) box.removeChild(box.firstChild);
    for (const p of ps) box.appendChild(problemLine(p.text));
  }
  const wraps = body.querySelectorAll('.field[data-node], .block[data-node], .port-edit[data-node]');
  for (const w of wraps) {
    if (!w.hasAttribute('data-field') && !w.hasAttribute('data-port')) continue;
    const nodeId = w.dataset.node;
    const field = w.dataset.field || '';
    const port = w.dataset.port || '';
    let ps;
    if (port) ps = problemList.filter(function (p) { return p.node === nodeId && p.port === port; });
    else ps = problemList.filter(function (p) { return p.node === nodeId && p.field === field && !p.port; });
    const sev = worstSeverity(ps);
    w.classList.toggle('has-error', sev === 'error');
    w.classList.toggle('has-warning', sev === 'warning');
    const msg = w.querySelector('.field-msgs');
    if (!msg) continue;
    while (msg.firstChild) msg.removeChild(msg.firstChild);
    for (const p of ps) msg.appendChild(problemLine(p.text));
  }
}

function problemLine(text) {
  const line = h('div', 'prob-line');
  line.appendChild(h('span', 'prob-dot', '!'));
  line.appendChild(h('span', '', text));
  return line;
}
