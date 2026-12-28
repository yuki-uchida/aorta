// Flow data: node types, generated ids and ports, normalisation, undo and redo.

const FLOW_VERSION = 1;
const MAX_NODES = 500;
const MAX_EDGES = 2000;
const MAX_TEXT = 8000;
const MAX_LIST = 100;

const VALID_METHODS = Object.create(null);
for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) VALID_METHODS[m] = 1;

const TYPES = [
  { type: 'say', name: '話す', desc: '決まった文を読み上げる', title: '話す' },
  { type: 'listen', name: '聞く', desc: '相手の言葉を待って受け取る', title: '聞く' },
  { type: 'model', name: 'AIに任せる', desc: 'AIと会話し、出口を選ばせる', title: 'AIに任せる' },
  { type: 'branch', name: '分ける', desc: '値によって行き先を分ける', title: '分ける' },
  { type: 'call', name: '外部に問い合わせる', desc: 'APIを呼んで結果を受け取る', title: '外部に問い合わせる' },
  { type: 'end', name: '終わる', desc: '話してから会話を終える', title: '終わる' },
];
const TYPE_MAP = Object.create(null);
for (const t of TYPES) TYPE_MAP[t.type] = t;

const EXIT_NEXT = { port: 'next', label: '次へ' };
const EXIT_SILENCE = { port: 'silence', label: '黙っていた' };
const EXIT_FAILED = { port: 'failed', label: 'うまく行かなかった' };
const EXIT_OK = { port: 'ok', label: '成功' };
const EXIT_ELSE = { port: 'else', label: 'それ以外' };

const TESTS = [
  { id: 'equals', name: 'どれかと同じ', values: 'many' },
  { id: 'contains', name: 'どれかを含む', values: 'many' },
  { id: 'exists', name: '入力がある', values: 'none' },
  { id: 'less', name: '小さい', values: 'one' },
  { id: 'greater', name: '大きい', values: 'one' },
  { id: 'visits', name: 'ここに来た回数', values: 'one' },
];
const TEST_MAP = Object.create(null);
for (const t of TESTS) TEST_MAP[t.id] = t;

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function str(v, d) { return typeof v === 'string' ? v : (d === undefined ? '' : d); }
function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
function bool(v, d) { return typeof v === 'boolean' ? v : d; }
function int(v, d) { return Math.round(num(v, d)); }
function list(v, what) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(what + ' は一覧（配列）である必要があります。');
  return v;
}

function blankFlow(name) {
  return { version: FLOW_VERSION, name: name || '新しい流れ', inputs: [], start: '', nodes: [], edges: [] };
}

function newNodeId(nodes) {
  let max = 0;
  for (const n of nodes) {
    const m = /^n(\d+)$/.exec(n.id);
    if (m) max = Math.max(max, +m[1]);
  }
  let i = max + 1;
  while (true) {
    let used = false;
    for (const n of nodes) if (n.id === 'n' + i) used = true;
    if (!used) return 'n' + i;
    i += 1;
  }
}

function newPort(prefix, used) {
  let i = 1;
  while (used.indexOf(prefix + i) >= 0) i += 1;
  return prefix + i;
}

function newCase(existing) {
  const used = [];
  for (const c of existing || []) used.push(c.port);
  return { port: newPort('c', used), label: '', variable: '', test: 'equals', values: [''] };
}

function newExit(node) {
  const used = [];
  for (const e of node.exits) used.push(e.port);
  return { port: newPort('e', used), label: '', description: '', variables: [] };
}

function newInput(existing) {
  const used = [];
  for (const x of existing || []) used.push(x.name);
  let i = 1;
  while (used.indexOf('input' + i) >= 0) i += 1;
  return { name: 'input' + i, example: '' };
}

function newNode(type, x, y, nodes) {
  const meta = TYPE_MAP[type];
  const node = { id: newNodeId(nodes || []), type: type, title: meta.title, x: Math.round(x), y: Math.round(y) };
  if (type === 'say') { node.text = ''; node.barge_in = true; }
  else if (type === 'listen') { node.variable = ''; node.silence_ms = 8000; }
  else if (type === 'model') {
    node.instructions = ''; node.silence_ms = 10000; node.max_turns = 20;
    node.exits = [{ port: 'e1', label: '', description: '', variables: [] }];
  }
  else if (type === 'branch') { node.cases = [newCase([])]; }
  else if (type === 'call') {
    node.method = 'POST'; node.url = ''; node.headers = []; node.body = ''; node.timeout_ms = 10000; node.save = [];
  }
  else if (type === 'end') { node.text = ''; }
  return node;
}

// The exits of a node as the canvas and the checks see them: port is the machine name, label the human one.
function portsOf(node) {
  if (!node) return [];
  switch (node.type) {
    case 'say': return [EXIT_NEXT];
    case 'listen': return [EXIT_NEXT, EXIT_SILENCE];
    case 'model': {
      const out = [];
      for (const e of node.exits) out.push({ port: e.port, label: e.label || '（名前なし）', custom: true });
      out.push(EXIT_SILENCE, EXIT_FAILED);
      return out;
    }
    case 'branch': {
      const out = [];
      for (const c of node.cases) out.push({ port: c.port, label: c.label || '（名前なし）', custom: true });
      out.push(EXIT_ELSE);
      return out;
    }
    case 'call': return [EXIT_OK, EXIT_FAILED];
    default: return [];
  }
}

function charCount(s) {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

function checkText(value, what) {
  if (typeof value !== 'string') throw new Error(what + ' は文字である必要があります。');
  if (charCount(value) > MAX_TEXT) throw new Error(what + ' が長すぎます（' + MAX_TEXT + '文字まで）。');
  return value;
}

function checkList(arr, what) {
  if (arr.length > MAX_LIST) throw new Error(what + ' が多すぎます（' + MAX_LIST + '個まで）。');
  return arr;
}

function normCase(raw) {
  if (!isObj(raw)) throw new Error('分けるノードの条件の形が正しくありません。');
  const rawValues = checkList(list(raw.values, '条件の値'), '条件の値');
  const values = rawValues.map(function (v) {
    if (typeof v !== 'string') throw new Error('条件の値は文字列である必要があります。');
    return checkText(v, '条件の値');
  });
  return { port: str(raw.port), label: str(raw.label), variable: str(raw.variable), test: str(raw.test), values: values };
}

function normExit(raw) {
  if (!isObj(raw)) throw new Error('AIに任せるノードの出口の形が正しくありません。');
  const rawVars = checkList(list(raw.variables, '出口の変数'), '出口の変数');
  const vars = rawVars.map(function (v) {
    if (!isObj(v)) throw new Error('出口の変数の形が正しくありません。');
    return { name: str(v.name), description: checkText(str(v.description), '変数の説明') };
  });
  return { port: str(raw.port), label: str(raw.label), description: checkText(str(raw.description), '出口の説明'), variables: vars };
}

function normNode(raw) {
  if (!isObj(raw)) throw new Error('ノードの形が正しくありません。');
  const type = str(raw.type);
  if (!TYPE_MAP[type]) throw new Error('知らないノードの種類です: ' + (type || '（空）'));
  const id = str(raw.id);
  if (!id) throw new Error('ノードに id がありません。');
  const node = { id: id, type: type, title: str(raw.title), x: int(raw.x, 0), y: int(raw.y, 0) };
  if (type === 'say') { node.text = checkText(str(raw.text), '話す文'); node.barge_in = bool(raw.barge_in, true); }
  else if (type === 'listen') { node.variable = str(raw.variable); node.silence_ms = int(raw.silence_ms, 8000); }
  else if (type === 'model') {
    node.instructions = checkText(str(raw.instructions), 'AIへの指示');
    node.silence_ms = int(raw.silence_ms, 10000);
    node.max_turns = int(raw.max_turns, 20);
    node.exits = checkList(list(raw.exits, '出口'), '出口').map(normExit);
  }
  else if (type === 'branch') {
    node.cases = checkList(list(raw.cases, '条件'), '条件').map(normCase);
  }
  else if (type === 'call') {
    node.method = str(raw.method);
    node.url = str(raw.url);
    node.headers = checkList(list(raw.headers, 'ヘッダー'), 'ヘッダー').map(function (h) {
      if (!isObj(h)) throw new Error('ヘッダーの形が正しくありません。');
      return { name: str(h.name), value: str(h.value) };
    });
    node.body = checkText(str(raw.body), '本文');
    node.timeout_ms = int(raw.timeout_ms, 10000);
    node.save = checkList(list(raw.save, '保存する変数'), '保存する変数').map(function (s) {
      if (!isObj(s)) throw new Error('保存する変数の形が正しくありません。');
      return { variable: str(s.variable), path: str(s.path) };
    });
  }
  else if (type === 'end') { node.text = checkText(str(raw.text), '終わりの文'); }
  return node;
}

// Turns parsed JSON (from the server, a file or localStorage) into a flow the editor can hold.
// Throws an Error with a Japanese message when the value is not a version 1 flow.
function normalizeFlow(raw) {
  if (!isObj(raw)) throw new Error('流れのJSONは {...} の形である必要があります。');
  const version = raw.version === undefined ? FLOW_VERSION : raw.version;
  if (typeof version !== 'number' || version !== FLOW_VERSION) {
    throw new Error('この流れは別の版（version ' + String(version) + '）なので開けません。');
  }
  const rawNodes = list(raw.nodes, 'nodes');
  const rawEdges = list(raw.edges, 'edges');
  if (rawNodes.length > MAX_NODES) throw new Error('ノードが多すぎます（' + MAX_NODES + '個まで）。');
  if (rawEdges.length > MAX_EDGES) throw new Error('線が多すぎます（' + MAX_EDGES + '本まで）。');
  const nodes = rawNodes.map(normNode);
  const ids = new Set();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new Error('ノードの id が重なっています: ' + n.id);
    ids.add(n.id);
  }
  const inputs = list(raw.inputs, 'inputs').map(function (x) {
    if (!isObj(x)) throw new Error('inputs の形が正しくありません。');
    return { name: str(x.name), example: str(x.example) };
  });
  const edges = rawEdges.map(function (e) {
    if (!isObj(e)) throw new Error('線の形が正しくありません。');
    return { from: str(e.from), port: str(e.port), to: str(e.to) };
  });
  const start = str(raw.start);
  return {
    version: FLOW_VERSION,
    name: str(raw.name, '名前のない流れ') || '名前のない流れ',
    inputs: inputs,
    start: start,
    nodes: nodes,
    edges: edges,
  };
}

// The server reads these fields as whole numbers, so they are always written as safe integers.
const WHOLE_FIELDS = Object.create(null);
for (const k of ['x', 'y', 'silence_ms', 'max_turns', 'timeout_ms']) WHOLE_FIELDS[k] = 1;
const UNSIGNED_FIELDS = Object.create(null);
for (const k of ['silence_ms', 'max_turns', 'timeout_ms']) UNSIGNED_FIELDS[k] = 1;
function serializeFlow(f) {
  return JSON.stringify(f, function (key, value) {
    if (WHOLE_FIELDS[key] && typeof value === 'number') {
      if (!isFinite(value)) return 0;
      const n = Math.round(value);
      if (UNSIGNED_FIELDS[key]) return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, n));
      return Math.max(-Number.MAX_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, n));
    }
    return value;
  });
}

function cloneFlow(f) {
  return JSON.parse(JSON.stringify(f));
}

function nodeById(f, id) {
  for (const n of f.nodes) if (n.id === id) return n;
  return null;
}

function edgeFrom(f, from, port) {
  for (const e of f.edges) if (e.from === from && e.port === port) return e;
  return null;
}

// ---- undo and redo: snapshots of the whole flow; typed runs merge into one step ----

const HIST_LIMIT = 100;
const HIST_TYPING_MS = 900;
const hist = { past: [], future: [], key: null, at: 0 };

function histInit() {
  hist.past.length = 0;
  hist.future.length = 0;
  hist.key = null;
  hist.at = 0;
}

// Call before changing the flow. A repeated key within the window continues the same undo step.
function histBefore(f, key) {
  const now = Date.now();
  if (key && hist.key === key && now - hist.at < HIST_TYPING_MS) {
    hist.at = now;
    return;
  }
  hist.past.push(serializeFlow(f));
  if (hist.past.length > HIST_LIMIT) hist.past.shift();
  hist.future.length = 0;
  hist.key = key || null;
  hist.at = key ? now : 0;
}

function histUndo(current) {
  if (!hist.past.length) return null;
  hist.future.push(serializeFlow(current));
  hist.key = null;
  return JSON.parse(hist.past.pop());
}

function histRedo(current) {
  if (!hist.future.length) return null;
  hist.past.push(serializeFlow(current));
  hist.key = null;
  return JSON.parse(hist.future.pop());
}

function histCanUndo() { return hist.past.length > 0; }
function histCanRedo() { return hist.future.length > 0; }
