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

function nodeLabel(n) { return (n.title || '（名前なし）') + ' — ' + TYPE_MAP[n.type].name; }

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
    op.textContent = value === '' ? '（つながっていない）' : value + '（見つかりません）';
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
    const b = mkBtn('変数を入れる', 'var-btn', '使える変数の一覧から選んで入れる', function () { varPopInsert(control); });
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
  const opts = [{ value: '', label: '（つながっていない）' }];
  for (const n of flow.nodes) opts.push({ value: n.id, label: nodeLabel(n) });
  const s = selectOf(opts, cur ? cur.to : '');
  s.setAttribute('aria-label', '出口の行き先');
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
  const up = mkBtn('↑', 'tiny', '上へ移動', function () { onMove(idx, -1); });
  up.disabled = idx === 0;
  const down = mkBtn('↓', 'tiny', '下へ移動', function () { onMove(idx, 1); });
  down.disabled = idx === list.length - 1;
  tools.appendChild(up);
  tools.appendChild(down);
  tools.appendChild(mkBtn('×', 'tiny danger', '削除', function () { onRemove(idx); }));
  head.appendChild(tools);
  return head;
}

// ---- node settings ----

function nodeCommonFields(node) {
  const out = [];
  const title = inp(node.title, '例: あいさつ');
  editText(node.id, 'title', title, function (v) { node.title = v; });
  out.push(markField(node.id, 'title', title, 'ノードの名前', '図の中で見出しになります。', false));
  return out;
}

function sayFields(node, body) {
  const text = ta(node.text, 4, '例: お電話ありがとうございます。');
  editText(node.id, 'text', text, function (v) { node.text = v; }, true);
  body.appendChild(markField(node.id, 'text', text, '話す文', '相手に読み上げる文です。{{変数}} で値が入ります。', true));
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
  wrap.appendChild(h('span', '', '途中で話しかけられたら止まる'));
  const f = h('div', 'field');
  f.dataset.node = node.id;
  f.appendChild(wrap);
  f.appendChild(h('div', 'fhint', 'オフにすると、話し終えるまで相手の言葉を聞きません。'));
  body.appendChild(f);
}

function listenFields(node, body) {
  const v = inp(node.variable, '例: wish');
  v.classList.add('mono');
  editText(node.id, 'variable', v, function (val) { node.variable = val; });
  body.appendChild(markField(node.id, 'variable', v, '受け取る変数名', '相手が話した内容を入れる変数の名前です。', false));
  body.appendChild(clockField(node.id, node, 'silence_ms', 'silence_ms', '待つ時間（秒）', '相手が黙っていたら、この時間で打ち切ります。'));
  const add = mkBtn('はい／いいえの分岐を後ろに追加', 'wide', '聞いた言葉を「はい」「いいえ」に分ける分岐を作る', function () { addYesNoBranch(node); });
  body.appendChild(add);
  body.appendChild(h('div', 'fhint', '「はい」と「いいえ」の言い方だけで振り分ける分岐を作り、このノードの次につなぎます。'));
}

function addYesNoBranch(listen) {
  if (!canAddNode()) return;
  if (!canAddEdge()) return;
  const old = edgeFrom(flow, listen.id, 'next');
  histBefore(flow, null);
  const br = newNode('branch', listen.x + 310, Math.max(0, listen.y - 30), flow.nodes);
  br.title = 'はい／いいえ';
  const variable = listen.variable.trim();
  br.cases = [
    { port: 'c1', label: 'はい', variable: variable, test: 'contains', values: ['はい', 'ええ', 'お願いします', '大丈夫'] },
    { port: 'c2', label: 'いいえ', variable: variable, test: 'contains', values: ['いいえ', 'いや', '違います', 'やめ'] },
  ];
  flow.nodes.push(br);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === listen.id && e.port === 'next'); });
  flow.edges.push({ from: listen.id, port: 'next', to: br.id });
  if (old && nodeById(flow, old.to)) flow.edges.push({ from: br.id, port: 'else', to: old.to });
  afterStructure();
  selectOnly(br.id);
  notify('はい／いいえの分岐を追加しました。');
}

function modelFields(node, body) {
  const ins = ta(node.instructions, 6, '例: 日付と人数を聞く。今日は{{today}}。');
  editText(node.id, 'instructions', ins, function (v) { node.instructions = v; }, true);
  body.appendChild(markField(node.id, 'instructions', ins, 'AIへの指示', 'AIに伝える役割と話し方です。{{変数}} で値が入ります。', true));
  body.appendChild(clockField(node.id, node, 'silence_ms', 'silence_ms', '黙っていたら終える時間（秒）', '相手がこの時間黙ると、会話を終えて「黙っていた」の出口に進みます。'));
  const mt = numInp(node.max_turns, 1, 1);
  editNum(node.id, 'max_turns', mt, function (v) { node.max_turns = Math.max(0, Math.round(v)); });
  mt.addEventListener('change', function () { mt.value = node.max_turns; });
  body.appendChild(markField(node.id, 'max_turns', mt, 'やりとりの上限', 'AIが聞き返せる回数の上限です。例: 20', false));

  body.appendChild(h('div', 'sec-title', 'AIが選ぶ出口'));
  body.appendChild(h('div', 'fhint', 'AIは、下の説明を手がかりに出口を選びます。'));
  node.exits.forEach(function (ex, i) {
    const blk = h('div', 'block');
    blk.dataset.node = node.id;
    blk.dataset.field = '';
    blk.dataset.port = ex.port;
    blk.appendChild(blockHead('出口 ' + (i + 1), node.exits, i, function (idx, dir) { moveItem(node.exits, idx, dir); }, function (idx) { removeExit(node, idx); }));
    const lb = inp(ex.label, '例: 聞けた');
    editText(node.id, 'exit.label.' + ex.port, lb, function (v) { ex.label = v; });
    blk.appendChild(labField('出口の名前', lb, '図の中の出口に出す名前です。'));
    const de = ta(ex.description, 2, '例: 日付と人数がそろった');
    editText(node.id, 'exit.desc.' + ex.port, de, function (v) { ex.description = v; });
    blk.appendChild(labField('どんなとき選ぶか', de, 'AIがこの出口を選ぶ手がかりになる説明です。'));
    blk.appendChild(h('div', 'sub-title', 'この出口で決まる変数'));
    ex.variables.forEach(function (v, vi) {
      const vr = h('div', 'row3');
      const n1 = inp(v.name, '名前 例: date');
      n1.classList.add('mono');
      editText(node.id, 'exit.var.name.' + ex.port + '.' + vi, n1, function (val) { v.name = val; });
      const n2 = inp(v.description, '説明 例: 予約の日付');
      editText(node.id, 'exit.var.desc.' + ex.port + '.' + vi, n2, function (val) { v.description = val; });
      vr.appendChild(n1);
      vr.appendChild(n2);
      vr.appendChild(mkBtn('×', 'tiny danger', '変数を削除', function () {
        histBefore(flow, null); ex.variables.splice(vi, 1); afterStructure(); renderInspector();
      }));
      blk.appendChild(vr);
    });
    blk.appendChild(mkBtn('変数を追加', 'small', 'この出口で決まる変数を増やす', function () {
      histBefore(flow, null); ex.variables.push({ name: '', description: '' }); afterStructure(); renderInspector();
    }));
    const tg = h('div', 'target-row');
    tg.appendChild(h('span', 'target-lab', '行き先'));
    tg.appendChild(targetSelect(node.id, ex.port));
    blk.appendChild(tg);
    blk.appendChild(h('div', 'field-msgs'));
    body.appendChild(blk);
  });
  body.appendChild(mkBtn('出口を追加', 'wide', 'AIが選ぶ出口を増やす', function () {
    if (node.exits.length >= 30) { notify('出口は30個までです。'); return; }
    histBefore(flow, null); node.exits.push(newExit(node)); afterStructure(); renderInspector();
  }));
  body.appendChild(h('div', 'sec-title', '決まった出口'));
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
  body.appendChild(h('div', 'sec-title', '上から順に調べる条件'));
  body.appendChild(h('div', 'fhint', '最初に合った条件の出口へ進みます。どれにも合わなければ「それ以外」へ進みます。'));
  node.cases.forEach(function (c, i) {
    const blk = h('div', 'block');
    blk.dataset.node = node.id;
    blk.dataset.field = '';
    blk.dataset.port = c.port;
    blk.appendChild(blockHead('条件 ' + (i + 1), node.cases, i, function (idx, dir) { moveItem(node.cases, idx, dir); }, function (idx) { removeCase(node, idx); }));
    const lb = inp(c.label, '例: 予約');
    editText(node.id, 'case.label.' + c.port, lb, function (v) { c.label = v; });
    blk.appendChild(labField('条件の名前', lb, '図の中の出口に出す名前です。'));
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
    blk.appendChild(labField('比べ方', test, '値が条件に合うかどうかの調べ方です。'));
    if (c.test !== 'visits') {
      const v = inp(c.variable, '例: wish');
      v.classList.add('mono');
      editText(node.id, 'case.variable.' + c.port, v, function (val) { c.variable = val; });
      blk.appendChild(labField('比べる変数', v, '値が入っている変数の名前です。'));
    }
    const meta = TEST_MAP[c.test];
    if (meta.values === 'many') {
      blk.appendChild(h('div', 'fhint', 'どれか1つに当てはまれば、この条件に合います。'));
      c.values.forEach(function (val, vi) {
        const r = h('div', 'row2');
        const inp1 = inp(val, '例: 予約');
        editText(node.id, 'case.value.' + c.port + '.' + vi, inp1, function (x) { c.values[vi] = x; });
        r.appendChild(inp1);
        const rm = mkBtn('×', 'tiny danger', '値を削除', function () {
          histBefore(flow, null); c.values.splice(vi, 1); if (!c.values.length) c.values.push(''); afterStructure(); renderInspector();
        });
        rm.disabled = c.values.length <= 1;
        r.appendChild(rm);
        blk.appendChild(r);
      });
      blk.appendChild(mkBtn('値を追加', 'small', '比べる値を増やす', function () {
        histBefore(flow, null); c.values.push(''); afterStructure(); renderInspector();
      }));
    } else if (meta.values === 'one') {
      const label = c.test === 'visits' ? '回数' : '比べる数';
      const hint = c.test === 'visits' ? 'このノードに来た回数が、この数以上なら合います。' : 'この数と比べます。';
      const inp1 = inp(c.values.length ? c.values[0] : '', c.test === 'visits' ? '例: 3' : '例: 5');
      editText(node.id, 'case.value.' + c.port + '.0', inp1, function (x) { c.values = [x]; });
      blk.appendChild(labField(label, inp1, hint));
    }
    const tg = h('div', 'target-row');
    tg.appendChild(h('span', 'target-lab', '行き先'));
    tg.appendChild(targetSelect(node.id, c.port));
    blk.appendChild(tg);
    blk.appendChild(h('div', 'field-msgs'));
    body.appendChild(blk);
  });
  body.appendChild(mkBtn('条件を追加', 'wide', '条件を下に増やす', function () {
    histBefore(flow, null); node.cases.push(newCase(node.cases)); afterStructure(); renderInspector();
  }));
  body.appendChild(h('div', 'sec-title', '決まった出口'));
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
  body.appendChild(markField(node.id, 'method', msel, 'HTTPの方法', 'ふつうはGET（取り出す）かPOST（送る）です。', false));
  const url = inp(node.url, '例: http://localhost:9000/book');
  url.classList.add('mono');
  editText(node.id, 'url', url, function (v) { node.url = v; }, true);
  body.appendChild(markField(node.id, 'url', url, 'URL', 'http:// で始まる宛先です。{{変数}} はURL用に変換されて入ります。', true));

  body.appendChild(h('div', 'sec-title', 'ヘッダー'));
  const hdrRows = h('div', 'rows hdr-rows');
  body.appendChild(hdrRows);
  node.headers.forEach(function (hd, i) {
    const r = h('div', 'row3');
    const n1 = inp(hd.name, '名前 例: Content-Type');
    editText(node.id, 'hdr.name.' + i, n1, function (v) { hd.name = v; });
    const n2 = inp(hd.value, '値 例: application/json');
    editText(node.id, 'hdr.val.' + i, n2, function (v) { hd.value = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', 'ヘッダーを削除', function () {
      histBefore(flow, null); node.headers.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    hdrRows.appendChild(r);
  });
  body.appendChild(mkBtn('ヘッダーを追加', 'small', '送るヘッダーを増やす', function () {
    histBefore(flow, null); node.headers.push({ name: '', value: '' }); afterContentEdit(); renderInspector();
  }));

  const bd = ta(node.body, 3, '例: {"when":"{{when}}"}');
  editText(node.id, 'body', bd, function (v) { node.body = v; }, true);
  body.appendChild(markField(node.id, 'body', bd, '送る本文', 'JSONなど。{{変数}} は文字列として安全に入ります。', true));
  body.appendChild(clockField(node.id, node, 'timeout_ms', 'timeout_ms', '待つ時間（秒）', '応答がないときは失敗として打ち切ります。'));

  body.appendChild(h('div', 'sec-title', '結果を入れる変数'));
  body.appendChild(h('div', 'fhint', '応答のJSONから取り出した値を、変数に入れます。取り出す場所が空なら、本文全体を入れます。'));
  const saveRows = h('div', 'rows save-rows');
  body.appendChild(saveRows);
  node.save.forEach(function (s, i) {
    const r = h('div', 'row3');
    const n1 = inp(s.variable, '変数 例: number');
    n1.classList.add('mono');
    editText(node.id, 'save.var.' + i, n1, function (v) { s.variable = v; });
    const n2 = inp(s.path, '取り出す場所 例: booking.id');
    n2.classList.add('mono');
    editText(node.id, 'save.path.' + i, n2, function (v) { s.path = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', '保存先を削除', function () {
      histBefore(flow, null); node.save.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    saveRows.appendChild(r);
  });
  const saveWrap = h('div', 'field');
  saveWrap.dataset.node = node.id;
  saveWrap.dataset.field = 'save';
  saveWrap.appendChild(mkBtn('保存先を追加', 'small', '結果を入れる変数を増やす', function () {
    histBefore(flow, null); node.save.push({ variable: '', path: '' }); afterContentEdit(); renderInspector();
  }));
  saveWrap.appendChild(h('div', 'field-msgs'));
  body.appendChild(saveWrap);

  body.appendChild(h('div', 'sec-title', '出口'));
  body.appendChild(portRowFixed(node, EXIT_OK));
  body.appendChild(portRowFixed(node, EXIT_FAILED));
}

function endFields(node, body) {
  const text = ta(node.text, 3, '例: それでは、お電話ありがとうございました。');
  editText(node.id, 'text', text, function (v) { node.text = v; }, true);
  body.appendChild(markField(node.id, 'text', text, '最後に話す文', '空なら何も言わずに終わります。{{変数}} で値が入ります。', true));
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
    actions.appendChild(h('span', 'start-flag', '開始ノード'));
  } else {
    actions.appendChild(mkBtn('開始にする', 'small', 'このノードを開始にする', function () {
      histBefore(flow, null); flow.start = node.id; afterStructure(); selectionChanged();
    }));
  }
  actions.appendChild(mkBtn('複製', 'small', 'このノードを複製', function () { duplicateSelection(); }));
  actions.appendChild(mkBtn('削除', 'small danger', 'このノードを削除', function () { deleteSelection(); }));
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
    const sec = h('div', 'sec-title', '出口の行き先');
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
  const badges = { input: '外から入る値', missing: '代入されていません', unused: '使われていません', ok: '使えます' };
  const cls = rep.state === 'missing' ? ' warning' : (rep.state === 'unused' ? ' dim' : '');
  top.appendChild(h('span', 'var-state' + cls, badges[rep.state]));
  row.appendChild(top);
  if (rep.input) row.appendChild(h('div', 'var-line', '例: ' + (rep.input.example || '（例なし）')));
  for (const d of rep.defs) row.appendChild(placeLine('代入', d));
  for (const u of rep.uses) row.appendChild(placeLine('使用', u));
  return row;
}

function placeLine(kind, place) {
  const line = h('div', 'var-line');
  line.appendChild(h('span', 'var-kind', kind + '：'));
  const b = mkBtn(place.what, 'place-link', 'このノードを選ぶ', function () {
    const n = nodeById(flow, place.node);
    if (n) { selectOnly(n.id); revealNode(n.id); const f = document.querySelector('#inspector-body input, #inspector-body textarea, #inspector-body select'); if (f) f.focus({ preventScroll: true }); }
  });
  line.appendChild(b);
  return line;
}

function renderFlowInspector(body) {
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', '流れの設定'));
  head.firstChild.appendChild(h('div', 'insp-desc', '何も選んでいないときは、流れ全体の設定です。'));
  body.appendChild(head);
  body.appendChild(problemBox('flow-problems', ''));

  const name = inp(flow.name, '例: 予約の受付');
  editText('', 'name', name, function (v) { flow.name = v; });
  body.appendChild(markField('', 'name', name, '流れの名前', '保存した流れの一覧に出る名前です。', false));

  const startOpts = [{ value: '', label: '（決まっていません）' }];
  for (const n of flow.nodes) startOpts.push({ value: n.id, label: nodeLabel(n) });
  const startSel = selectOf(startOpts, flow.start);
  startSel.addEventListener('change', function () {
    histBefore(flow, null); flow.start = startSel.value; afterStructure(); selectionChanged();
  });
  body.appendChild(markField('', 'start', startSel, '開始ノード', '電話がかかってきたとき、最初に動くノードです。', false));

  body.appendChild(h('div', 'sec-title', '外から入る値'));
  body.appendChild(h('div', 'fhint', '電話を始める前に決まっている値です。試し運転では「例」が最初に入り、変数のように {{名前}} で使えます。'));
  const inputRows = h('div', 'rows input-rows');
  body.appendChild(inputRows);
  flow.inputs.forEach(function (x, i) {
    const r = h('div', 'row3');
    const n1 = inp(x.name, '名前 例: today');
    n1.classList.add('mono');
    editText('', 'input.name.' + i, n1, function (v) { x.name = v; });
    const n2 = inp(x.example, '例 例: 12月28日');
    editText('', 'input.example.' + i, n2, function (v) { x.example = v; });
    r.appendChild(n1); r.appendChild(n2);
    r.appendChild(mkBtn('×', 'tiny danger', '入力を削除', function () {
      histBefore(flow, null); flow.inputs.splice(i, 1); afterContentEdit(); renderInspector();
    }));
    inputRows.appendChild(r);
  });
  body.appendChild(mkBtn('入力を追加', 'small', '外から入る値を増やす', function () {
    histBefore(flow, null); flow.inputs.push(newInput(flow.inputs)); afterContentEdit(); renderInspector();
  }));

  body.appendChild(h('div', 'sec-title', '変数の一覧'));
  body.appendChild(h('div', 'fhint', 'どこで値が入り、どこで使われているかの一覧です。'));
  const reps = variableReport(flow);
  if (!reps.length) body.appendChild(h('div', 'fhint', 'まだ変数がありません。「聞く」ノードや「AIに任せる」の出口で作れます。'));
  const list = h('div', 'var-list');
  for (const rep of reps) list.appendChild(variableRow(rep));
  body.appendChild(list);

  body.appendChild(h('div', 'sec-title', 'この流れのまとめ'));
  const sum = h('div', 'fhint', 'ノード ' + flow.nodes.length + '個 ・ 線 ' + flow.edges.length + '本 ・ 外から入る値 ' + flow.inputs.length + '個');
  body.appendChild(sum);
  body.appendChild(h('div', 'fhint', '選んだノードをもう一度押すと、個別の設定が開きます。ドラッグで背景を移動、Ctrl＋ホイールで拡大・縮小、Shift＋ドラッグで範囲選択です。'));
}

function renderEdgeInspector(body) {
  const key = selEdge;
  let edge = null;
  for (const e of flow.edges) if (edgeKey(e.from, e.port) === key) { edge = e; break; }
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', 'つながり'));
  head.firstChild.appendChild(h('div', 'insp-desc', '2つのノードをつなぐ線を選んでいます。'));
  body.appendChild(head);
  if (!edge) { body.appendChild(h('div', 'fhint', 'この線は見つかりません。')); return; }
  const from = nodeById(flow, edge.from), to = nodeById(flow, edge.to);
  const p = from ? portsOf(from).find(function (x) { return x.port === edge.port; }) : null;
  const card = h('div', 'edge-card');
  card.appendChild(h('div', 'edge-from', (from ? (from.title || '名前なし') : '見つからないノード') + ' の出口「' + (p ? p.label : '?') + '」'));
  card.appendChild(h('div', 'edge-arrow', '↓'));
  card.appendChild(h('div', 'edge-to', to ? (to.title || '名前なし') : '（行き先が見つかりません）'));
  body.appendChild(card);
  body.appendChild(mkBtn('この線を削除', 'wide danger', '選んだ線を削除', function () {
    histBefore(flow, null);
    flow.edges = flow.edges.filter(function (e) { return edgeKey(e.from, e.port) !== key; });
    selEdge = null;
    afterStructure();
    selectionChanged();
  }));
  if (from) body.appendChild(mkBtn('元のノードを開く', 'wide', '線の元のノードを選ぶ', function () { selectOnly(from.id); }));
  body.appendChild(h('div', 'fhint', 'Deleteキーでも削除できます。出口のハンドルからドラッグしてつなぎ直すと、この線は置き換わります。'));
}

function renderMultiInspector(body) {
  const head = h('div', 'insp-head');
  head.appendChild(h('div', 'insp-head-text'));
  head.firstChild.appendChild(h('div', 'insp-type', sel.size + '個のノードを選んでいます'));
  head.firstChild.appendChild(h('div', 'insp-desc', 'まとめて動かす、複製する、削除することができます。'));
  body.appendChild(head);
  const acts = h('div', 'insp-actions');
  acts.appendChild(mkBtn('まとめて複製', 'small', '選んだノードをまとめて複製', function () { duplicateSelection(); }));
  acts.appendChild(mkBtn('まとめて削除', 'small danger', '選んだノードをまとめて削除', function () { deleteSelection(); }));
  body.appendChild(acts);
  const list = h('div', 'var-list');
  for (const n of flow.nodes) {
    if (!sel.has(n.id)) continue;
    const r = h('div', 'var-line');
    r.appendChild(mkBtn(nodeLabel(n), 'place-link', 'このノードだけを選ぶ', function () { selectOnly(n.id); revealNode(n.id); }));
    list.appendChild(r);
  }
  body.appendChild(list);
  body.appendChild(h('div', 'fhint', '矢印キーで10ずつ、Shift＋矢印キーで50ずつ動きます。Shift＋ドラッグで範囲を足して選べます。'));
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
