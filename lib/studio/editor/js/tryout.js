// Try it: the trial run panel. Talks to /api/talk over a WebSocket, shows the chat, the
// variables, the node being run (highlighted on the canvas) and answers calls by hand.

const tryRun = { ws: null, sessionId: '', running: false, awaiting: false, intentional: false, nodeId: '' };
let tryPanelOpen = false;
let tryInputsDraft = {};

function tryPanel() { return document.getElementById('try-panel'); }
function tryChat() { return document.getElementById('try-chat'); }

function scrollChat() {
  const c = tryChat();
  c.scrollTop = c.scrollHeight;
}

function chatClear() {
  const c = tryChat();
  while (c.firstChild) c.removeChild(c.firstChild);
}

function chatAdd(cls, who, text) {
  const row = h('div', 'msg ' + cls);
  if (who) row.appendChild(h('div', 'msg-who', who));
  const body = h('div', 'msg-body', text);
  row.appendChild(body);
  tryChat().appendChild(row);
  scrollChat();
  return row;
}

function chatDivider(text) {
  const row = h('div', 'msg-node', text);
  tryChat().appendChild(row);
  scrollChat();
}

function chatError(text) {
  chatAdd('error', L('Error', 'エラー'), text);
}

function setTryStatus(text, cls) {
  const st = document.getElementById('try-status');
  st.textContent = text;
  st.className = 'try-status' + (cls ? ' ' + cls : '');
}

function setTryVars(values) {
  const box = document.getElementById('try-vars');
  while (box.firstChild) box.removeChild(box.firstChild);
  const head = h('div', 'try-vars-head', L('Variable values', '変数の値'));
  box.appendChild(head);
  if (!values || typeof values !== 'object') {
    box.appendChild(h('div', 'try-vars-empty', L('No values yet.', 'まだ値が入っていません。')));
    return;
  }
  const keys = Object.keys(values);
  if (!keys.length) { box.appendChild(h('div', 'try-vars-empty', L('No values yet.', 'まだ値が入っていません。'))); return; }
  for (const k of keys) {
    const row = h('div', 'try-var');
    row.appendChild(h('span', 'try-var-name', '{{' + k + '}}'));
    const v = values[k];
    row.appendChild(h('span', 'try-var-val', typeof v === 'string' ? v : JSON.stringify(v)));
    box.appendChild(row);
  }
}

// ---- setup ----

function renderTrySetup() {
  const errors = problemList.filter(function (p) { return p.severity === 'error'; });
  const errBox = document.getElementById('try-errors');
  while (errBox.firstChild) errBox.removeChild(errBox.firstChild);
  errBox.hidden = errors.length === 0;
  if (errors.length) {
    errBox.appendChild(h('div', 'try-errors-title', L(errors.length + (errors.length === 1 ? ' error prevents' : ' errors prevent') + ' a trial run. Fix them and open it again.', 'エラーが ' + errors.length + '件あるため、試し運転できません。直してからもう一度開いてください。')));
    for (const p of errors) {
      const row = h('div', 'try-error-row');
      row.appendChild(h('span', 'prob-dot', '!'));
      row.appendChild(h('span', '', p.text));
      errBox.appendChild(row);
    }
  }
  const box = document.getElementById('try-inputs');
  while (box.firstChild) box.removeChild(box.firstChild);
  box.hidden = errors.length > 0;
  for (const x of flow.inputs) {
    const row = h('div', 'try-input-row');
    const id = 'try-in-' + (++uidSeq);
    const lab = h('label', 'try-input-lab', '{{' + (x.name || '?') + '}}');
    lab.htmlFor = id;
    const input = inp(tryInputsDraft[x.name] !== undefined ? tryInputsDraft[x.name] : x.example, L('Example: ' + (x.example || ''), '例: ' + (x.example || '')));
    input.id = id;
    input.dataset.input = x.name;
    row.appendChild(lab);
    row.appendChild(input);
    box.appendChild(row);
  }
  const realWrap = document.getElementById('try-real-wrap');
  realWrap.hidden = errors.length > 0;
  const hasModel = flow.nodes.some(function (n) { return n.type === 'model'; });
  const modelNote = document.getElementById('try-model-note');
  modelNote.hidden = !hasModel || errors.length > 0;
  modelNote.textContent = hasModel ? L('This flow uses Let AI handle it. The server needs a language model configured.', 'この流れには「AIに任せる」があります。サーバー側で言語モデルの設定が必要です。') : '';
  document.getElementById('try-start').hidden = errors.length > 0 || offline;
  if (offline) {
    errBox.hidden = false;
    realWrap.hidden = true;
    const row = h('div', 'try-error-row');
    row.appendChild(h('span', '', L("Can't reach the server, so a trial run can't start.", 'サーバーに接続できないため、試し運転はできません。')));
    errBox.appendChild(row);
  }
}

function initTryout() {
  document.getElementById('try-open').addEventListener('click', openTryPanel);
  document.getElementById('try-close').addEventListener('click', closeTryPanel);
  document.getElementById('try-start').addEventListener('click', startTryout);
  document.getElementById('try-again').addEventListener('click', resetTrySetup);
  document.getElementById('try-stop').addEventListener('click', resetTrySetup);
  document.getElementById('try-send').addEventListener('click', sendTypedText);
  document.getElementById('try-silence').addEventListener('click', sendSilence);
  const text = document.getElementById('try-text');
  text.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.isComposing && !ev.shiftKey) { ev.preventDefault(); sendTypedText(); }
  });
  setTryVars(null);
}

function openTryPanel() {
  tryPanelOpen = true;
  tryPanel().hidden = false;
  resetTrySetup();
  window.setTimeout(function () {
    const first = tryPanel().querySelector('#try-inputs input') || document.getElementById('try-start');
    if (first && !first.hidden) first.focus({ preventScroll: true });
  }, 0);
}

function closeTryPanel() {
  stopTryout();
  tryPanelOpen = false;
  tryPanel().hidden = true;
  setTryNode(null);
  if (typeof stopVoice === 'function') stopVoice();
  updateToolbar();
}

function showTrySetup(show) {
  document.getElementById('try-setup').hidden = !show;
  document.getElementById('try-run').hidden = show;
}

function resetTrySetup() {
  stopTryout();
  showTrySetup(true);
  chatClear();
  setTryVars(null);
  setTryStatus(L('Press Start with these values to begin the conversation.', '「この内容で始める」を押すと会話が始まります'));
  renderTrySetup();
}

function collectTryInputs() {
  const values = {};
  for (const x of flow.inputs) {
    const el = document.querySelector('#try-inputs input[data-input="' + (window.CSS && CSS.escape ? CSS.escape(x.name) : x.name) + '"]');
    const v = el ? el.value : (tryInputsDraft[x.name] !== undefined ? tryInputsDraft[x.name] : x.example);
    values[x.name] = v;
    tryInputsDraft[x.name] = v;
  }
  return values;
}

function startTryout() {
  if (tryRun.running) return;
  if (problemList.some(function (p) { return p.severity === 'error'; })) { resetTrySetup(); return; }
  const inputs = collectTryInputs();
  const realCalls = document.getElementById('try-real-calls').checked;
  showTrySetup(false);
  chatClear();
  setTryVars(null);
  setTryStatus(L('Connecting…', '接続しています…'));
  document.getElementById('try-again').hidden = true;
  document.getElementById('try-call').hidden = true;
  document.getElementById('try-input-row').hidden = true;
  if (offline) {
    setTryStatus(L('Could not connect', '接続できません'), 'err');
    chatError(L("Can't reach the server, so a trial run can't start.", 'サーバーに接続できないため、試し運転はできません。'));
    document.getElementById('try-again').hidden = false;
    return;
  }
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/talk';
  let ws;
  try { ws = new WebSocket(url); }
  catch (e) {
    setTryStatus(L('Could not connect', '接続できません'), 'err');
    chatError(L('Could not make the trial run connection.', '試し運転の接続を作れませんでした。'));
    document.getElementById('try-again').hidden = false;
    return;
  }
  tryRun.ws = ws;
  tryRun.intentional = false;
  tryRun.sessionId = '';
  tryRun.nodeId = '';
  ws.onopen = function () {
    sendTry({ type: 'start', flow: cloneFlow(flow), inputs: inputs, real_calls: realCalls });
    setTryStatus(L('Starting the conversation…', '会話を始めています…'));
  };
  ws.onmessage = function (ev) {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (isObj(msg)) onTryMessage(msg);
  };
  ws.onerror = function () {
    if (!tryRun.running) setTryStatus(L('Could not connect', '接続できません'), 'err');
  };
  ws.onclose = function () {
    if (tryRun.ws !== ws) return;
    const wasRunning = tryRun.running;
    tryRun.ws = null;
    tryRun.running = false;
    if (typeof stopVoice === 'function') stopVoice();
    if (tryRun.intentional) return;
    setTryStatus(L('Connection lost', '接続が切れました'), 'err');
    chatError(wasRunning
      ? L('The connection to the server was lost. Press Try again to try once more.', 'サーバーとの接続が切れました。もう一度試すには「もう一度試す」を押してください。')
      : L('Could not connect to the server. Check that the server is running.', 'サーバーに接続できませんでした。サーバーが動いているか確かめてください。'));
    document.getElementById('try-input-row').hidden = true;
    document.getElementById('try-call').hidden = true;
    document.getElementById('try-again').hidden = false;
  };
}

function sendTry(obj) {
  const ws = tryRun.ws;
  if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
  return false;
}

function stopTryout() {
  const ws = tryRun.ws;
  if (ws) {
    tryRun.intentional = true;
    if (ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'stop' })); } catch (e) { /* closing anyway */ } }
    try { ws.close(); } catch (e) { /* already closed */ }
  }
  tryRun.ws = null;
  tryRun.running = false;
  tryRun.awaiting = false;
  tryRun.sessionId = '';
  if (typeof stopVoice === 'function') stopVoice();
}

// ---- server messages ----

function nodeNameOf(id) {
  const n = nodeById(flow, id);
  return n ? (n.title || TYPE_MAP[n.type].name) : '';
}

function onTryMessage(msg) {
  switch (msg.type) {
    case 'session':
      tryRun.sessionId = str(msg.id);
      tryRun.running = true;
      setTryStatus(L('In conversation', '会話中'), 'live');
      document.getElementById('try-again').hidden = true;
      document.getElementById('try-input-row').hidden = false;
      break;
    case 'node': {
      const id = str(msg.id);
      tryRun.nodeId = id;
      if (nodeById(flow, id)) {
        setTryNode(id);
        chatDivider(L('Node: ' + nodeNameOf(id), 'ノード：' + nodeNameOf(id)));
      }
      break;
    }
    case 'say':
      chatAdd('say', L('Agent', 'エージェント'), str(msg.text));
      setTryStatus(L('The agent is speaking…', 'エージェントが話しています…'));
      if (typeof voiceTurn === 'function') voiceTurn('say');
      break;
    case 'user':
      chatAdd('user', L('You', 'あなた'), str(msg.text));
      break;
    case 'listen':
      tryRun.awaiting = true;
      setTryStatus(L('Your turn (type, use Speak with microphone, or press Silence)', 'あなたの番です（文字で送るか、「マイクで話す」か「無言」）'), 'your-turn');
      if (typeof voiceTurn === 'function') voiceTurn('listen');
      break;
    case 'variables':
      setTryVars(isObj(msg.values) ? msg.values : {});
      break;
    case 'call':
      tryRun.awaiting = false;
      if (typeof voiceTurn === 'function') voiceTurn('call');
      if (!document.getElementById('try-real-calls').checked) showCallCard(msg);
      else {
        tryRun.awaiting = true;
        setTryStatus(L('Calling the outside service…', '外部に問い合わせています…'));
        chatAdd('call', L('Call an API', '外部に問い合わせる'), str(msg.method) + ' ' + str(msg.url));
      }
      break;
    case 'end':
      tryRun.running = false;
      tryRun.awaiting = false;
      chatDivider(L('The conversation ended', '会話を終えました'));
      setTryStatus(L('Finished', '終わりました'), 'done');
      document.getElementById('try-input-row').hidden = true;
      document.getElementById('try-call').hidden = true;
      document.getElementById('try-again').hidden = false;
      if (typeof stopVoice === 'function') stopVoice();
      stopTryout();
      break;
    case 'error': {
      const nid = str(msg.node);
      chatError(str(msg.text, L('An error occurred.', 'エラーが起きました。')));
      if (nid && nodeById(flow, nid)) setTryNode(nid);
      setTryStatus(L('Stopped on an error', 'エラーで止まりました'), 'err');
      break;
    }
    default:
      break;
  }
}

// ---- answering a call by hand (real_calls is off) ----

function isSafeKey(k) {
  return k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
}

function setPathValue(root, path, value) {
  const parts = path.split('.').filter(function (s) { return s !== ''; });
  if (!parts.length) return value;
  for (const k of parts) if (!isSafeKey(k)) return root;
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const k = parts[i];
    if (i === parts.length - 1) { cur[k] = value; break; }
    if (!isObj(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  return root;
}

function callNodeFor(msg) {
  let n = nodeById(flow, tryRun.nodeId);
  if (n && n.type === 'call') return n;
  n = flow.nodes.find(function (x) { return x.type === 'call' && x.url === str(msg.url) && x.method === str(msg.method); });
  return n || null;
}

function defaultCallBody(node) {
  const root = {};
  if (!node || !node.save || !node.save.length) return '{}';
  for (const s of node.save) {
    if (!s.variable.trim()) continue;
    const path = s.path.trim();
    const made = setPathValue(root, path, L('(' + s.variable.trim() + ' value)', '（' + s.variable.trim() + 'の値）'));
    if (typeof made === 'string') return JSON.stringify(made);
  }
  return JSON.stringify(root, null, 2);
}

function showCallCard(msg) {
  const box = document.getElementById('try-call');
  while (box.firstChild) box.removeChild(box.firstChild);
  const node = callNodeFor(msg);
  const card = h('div', 'call-card');
  card.appendChild(h('div', 'call-title', L('Answer instead of calling the API (no real call is made)', '外部に問い合わせる代わりに答えます（実際には呼びません）')));
  const line = h('div', 'call-line');
  line.appendChild(h('span', 'call-method', str(msg.method)));
  line.appendChild(h('span', 'call-url', str(msg.url)));
  card.appendChild(line);
  const reqHead = h('div', 'call-lab', L('Request', '送る内容'));
  card.appendChild(reqHead);
  const req = h('pre', 'call-pre', str(msg.body, L('(no body)', '（本文なし）')));
  card.appendChild(req);
  const scope = h('div', 'call-scope');
  const lab = h('label', 'call-lab', L('Response when it succeeds (you can edit it)', '成功したときの応答（書き換えられます）'));
  lab.htmlFor = 'call-ok-body';
  scope.appendChild(lab);
  const area = ta('', 3);
  area.id = 'call-ok-body';
  area.value = defaultCallBody(node);
  scope.appendChild(area);
  card.appendChild(scope);
  const btns = h('div', 'call-btns');
  const ok = mkBtn(L('Succeed', '成功'), 'primary', L('Answer as succeeded', '成功したことにする'), function () {
    sendTry({ type: 'call_result', status: 200, body: area.value });
    finishCall(area.value, L('Answered as succeeded.', '成功として答えました。'));
  });
  const ng = mkBtn(L('Fail', '失敗'), 'danger', L('Answer as failed', '失敗したことにする'), function () {
    sendTry({ type: 'call_result', status: 500, body: '' });
    finishCall(L('(failed)', '（失敗）'), L('Answered as failed.', '失敗として答えました。'));
  });
  btns.appendChild(ng);
  btns.appendChild(ok);
  card.appendChild(btns);
  box.appendChild(card);
  box.hidden = false;
  setTryStatus(L('Answer whether the call succeeded or failed', '問い合わせの結果を「成功」か「失敗」で答えてください'), 'your-turn');
  if (ok.focus) ok.focus({ preventScroll: true });
  scrollChat();
}

function finishCall(bodyText, note) {
  const box = document.getElementById('try-call');
  const area = box.querySelector('textarea');
  if (area) area.disabled = true;
  for (const b of box.querySelectorAll('button')) b.disabled = true;
  const failedText = L('(failed)', '（失敗）');
  const bodyPart = bodyText && bodyText !== failedText ? L(' Response: ' + bodyText, ' 応答: ' + bodyText) : '';
  chatAdd('call', L('You (answered for the API)', 'あなた（代わりに回答）'), note + bodyPart);
  setTryStatus(L('Waiting for the response from the outside service…', '外部からの返事を待っています…'));
}

// ---- typing and silence ----

function sendTypedText() {
  const field = document.getElementById('try-text');
  const text = field.value;
  if (!tryRun.running || !tryRun.ws) return;
  if (!text.trim()) return;
  if (sendTry({ type: 'text', text: text })) {
    field.value = '';
    tryRun.awaiting = false;
    setTryStatus(L('Sent to the agent…', 'エージェントに届けました…'));
  }
}

function sendSilence() {
  if (!tryRun.running || !tryRun.ws) return;
  if (sendTry({ type: 'silence' })) {
    tryRun.awaiting = false;
    setTryStatus(L('Sent silence…', '無言を伝えました…'));
    chatDivider(L('(silence)', '（無言）'));
  }
}
