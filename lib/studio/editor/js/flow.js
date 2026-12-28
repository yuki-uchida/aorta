// Flow data: node types, generated ids and ports, normalisation, undo and redo.

const FLOW_VERSION = 1;
const MAX_NODES = 500;
const MAX_EDGES = 2000;
const MAX_TEXT = 8000;
const MAX_LIST = 100;

const VALID_METHODS = Object.create(null);
for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) VALID_METHODS[m] = 1;

const TYPES = [
  { type: 'say', name: L('Say', '話す'), desc: L('Speak a fixed text', '決まった文を読み上げる'), title: L('Say', '話す') },
  { type: 'listen', name: L('Listen', '聞く'), desc: L('Wait for the other side to speak and keep the words', '相手の言葉を待って受け取る'), title: L('Listen', '聞く') },
  { type: 'model', name: L('Let AI handle it', 'AIに任せる'), desc: L('Talk with AI and let it choose an exit', 'AIと会話し、出口を選ばせる'), title: L('Let AI handle it', 'AIに任せる') },
  { type: 'branch', name: L('Branch', '分ける'), desc: L('Choose where to go from a value', '値によって行き先を分ける'), title: L('Branch', '分ける') },
  { type: 'call', name: L('Call an API', '外部に問い合わせる'), desc: L('Call an API and keep the result', 'APIを呼んで結果を受け取る'), title: L('Call an API', '外部に問い合わせる') },
  { type: 'end', name: L('End', '終わる'), desc: L('Speak, then end the conversation', '話してから会話を終える'), title: L('End', '終わる') },
];
const TYPE_MAP = Object.create(null);
for (const t of TYPES) TYPE_MAP[t.type] = t;

const EXIT_NEXT = { port: 'next', label: L('Next', '次へ') };
const EXIT_SILENCE = { port: 'silence', label: L('Silence', '黙っていた') };
const EXIT_FAILED = { port: 'failed', label: L('Failed', 'うまく行かなかった') };
const EXIT_OK = { port: 'ok', label: L('OK', '成功') };
const EXIT_ELSE = { port: 'else', label: L('Else', 'それ以外') };

const TESTS = [
  { id: 'equals', name: L('Equals one of', 'どれかと同じ'), values: 'many' },
  { id: 'contains', name: L('Contains one of', 'どれかを含む'), values: 'many' },
  { id: 'exists', name: L('Has a value', '入力がある'), values: 'none' },
  { id: 'less', name: L('Is less than', '小さい'), values: 'one' },
  { id: 'greater', name: L('Is greater than', '大きい'), values: 'one' },
  { id: 'visits', name: L('Times reached', 'ここに来た回数'), values: 'one' },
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
  if (!Array.isArray(v)) throw new Error(L(what + ' must be a list (array).', what + ' は一覧（配列）である必要があります。'));
  return v;
}

function blankFlow(name) {
  return { version: FLOW_VERSION, name: name || L('New flow', '新しい流れ'), inputs: [], start: '', nodes: [], edges: [] };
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
      for (const e of node.exits) out.push({ port: e.port, label: e.label || L('(no name)', '（名前なし）'), custom: true });
      out.push(EXIT_SILENCE, EXIT_FAILED);
      return out;
    }
    case 'branch': {
      const out = [];
      for (const c of node.cases) out.push({ port: c.port, label: c.label || L('(no name)', '（名前なし）'), custom: true });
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
  if (typeof value !== 'string') throw new Error(L(what + ' must be text.', what + ' は文字である必要があります。'));
  if (charCount(value) > MAX_TEXT) throw new Error(L(what + ' is too long (at most ' + MAX_TEXT + ' characters).', what + ' が長すぎます（' + MAX_TEXT + '文字まで）。'));
  return value;
}

function checkList(arr, what) {
  if (arr.length > MAX_LIST) throw new Error(L(what + ' has too many items (at most ' + MAX_LIST + ').', what + ' が多すぎます（' + MAX_LIST + '個まで）。'));
  return arr;
}

function normCase(raw) {
  if (!isObj(raw)) throw new Error(L('A branch condition has the wrong shape.', '分けるノードの条件の形が正しくありません。'));
  const label = L('Condition values', '条件の値');
  const rawValues = checkList(list(raw.values, label), label);
  const values = rawValues.map(function (v) {
    if (typeof v !== 'string') throw new Error(L('A condition value must be a string.', '条件の値は文字列である必要があります。'));
    return checkText(v, label);
  });
  return { port: str(raw.port), label: str(raw.label), variable: str(raw.variable), test: str(raw.test), values: values };
}

function normExit(raw) {
  if (!isObj(raw)) throw new Error(L('An exit of a model node has the wrong shape.', 'AIに任せるノードの出口の形が正しくありません。'));
  const varsLabel = L('Exit variables', '出口の変数');
  const rawVars = checkList(list(raw.variables, varsLabel), varsLabel);
  const vars = rawVars.map(function (v) {
    if (!isObj(v)) throw new Error(L('An exit variable has the wrong shape.', '出口の変数の形が正しくありません。'));
    return { name: str(v.name), description: checkText(str(v.description), L('Variable description', '変数の説明')) };
  });
  return { port: str(raw.port), label: str(raw.label), description: checkText(str(raw.description), L('Exit description', '出口の説明')), variables: vars };
}

function normNode(raw) {
  if (!isObj(raw)) throw new Error(L('A node has the wrong shape.', 'ノードの形が正しくありません。'));
  const type = str(raw.type);
  if (!TYPE_MAP[type]) throw new Error(L('Unknown node type: ' + (type || '(empty)'), '知らないノードの種類です: ' + (type || '（空）')));
  const id = str(raw.id);
  if (!id) throw new Error(L('A node has no id.', 'ノードに id がありません。'));
  const node = { id: id, type: type, title: str(raw.title), x: int(raw.x, 0), y: int(raw.y, 0) };
  if (type === 'say') { node.text = checkText(str(raw.text), L('Text to say', '話す文')); node.barge_in = bool(raw.barge_in, true); }
  else if (type === 'listen') { node.variable = str(raw.variable); node.silence_ms = int(raw.silence_ms, 8000); }
  else if (type === 'model') {
    node.instructions = checkText(str(raw.instructions), L('Instructions for AI', 'AIへの指示'));
    node.silence_ms = int(raw.silence_ms, 10000);
    node.max_turns = int(raw.max_turns, 20);
    const exitsLabel = L('Exits', '出口');
    node.exits = checkList(list(raw.exits, exitsLabel), exitsLabel).map(normExit);
  }
  else if (type === 'branch') {
    const casesLabel = L('Conditions', '条件');
    node.cases = checkList(list(raw.cases, casesLabel), casesLabel).map(normCase);
  }
  else if (type === 'call') {
    node.method = str(raw.method);
    node.url = str(raw.url);
    const headersLabel = L('Headers', 'ヘッダー');
    node.headers = checkList(list(raw.headers, headersLabel), headersLabel).map(function (h) {
      if (!isObj(h)) throw new Error(L('A header has the wrong shape.', 'ヘッダーの形が正しくありません。'));
      return { name: str(h.name), value: str(h.value) };
    });
    node.body = checkText(str(raw.body), L('Body', '本文'));
    node.timeout_ms = int(raw.timeout_ms, 10000);
    const saveLabel = L('Variables to save', '保存する変数');
    node.save = checkList(list(raw.save, saveLabel), saveLabel).map(function (s) {
      if (!isObj(s)) throw new Error(L('A saved variable has the wrong shape.', '保存する変数の形が正しくありません。'));
      return { variable: str(s.variable), path: str(s.path) };
    });
  }
  else if (type === 'end') { node.text = checkText(str(raw.text), L('End text', '終わりの文')); }
  return node;
}

// Turns parsed JSON (from the server, a file or localStorage) into a flow the editor can hold.
// Throws an Error with a message in the page language when the value is not a version 1 flow.
function normalizeFlow(raw) {
  if (!isObj(raw)) throw new Error(L('The flow JSON must have the shape {...}.', '流れのJSONは {...} の形である必要があります。'));
  const version = raw.version === undefined ? FLOW_VERSION : raw.version;
  if (typeof version !== 'number' || version !== FLOW_VERSION) {
    throw new Error(L('This flow is another version (version ' + String(version) + ') and cannot be opened.', 'この流れは別の版（version ' + String(version) + '）なので開けません。'));
  }
  const rawNodes = list(raw.nodes, 'nodes');
  const rawEdges = list(raw.edges, 'edges');
  if (rawNodes.length > MAX_NODES) throw new Error(L('Too many nodes (at most ' + MAX_NODES + ').', 'ノードが多すぎます（' + MAX_NODES + '個まで）。'));
  if (rawEdges.length > MAX_EDGES) throw new Error(L('Too many edges (at most ' + MAX_EDGES + ').', '線が多すぎます（' + MAX_EDGES + '本まで）。'));
  const nodes = rawNodes.map(normNode);
  const ids = new Set();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new Error(L('Duplicate node id: ' + n.id, 'ノードの id が重なっています: ' + n.id));
    ids.add(n.id);
  }
  const inputs = list(raw.inputs, 'inputs').map(function (x) {
    if (!isObj(x)) throw new Error(L('An input has the wrong shape.', 'inputs の形が正しくありません。'));
    return { name: str(x.name), example: str(x.example) };
  });
  const edges = rawEdges.map(function (e) {
    if (!isObj(e)) throw new Error(L('An edge has the wrong shape.', '線の形が正しくありません。'));
    return { from: str(e.from), port: str(e.port), to: str(e.to) };
  });
  const start = str(raw.start);
  const fallback = L('Untitled flow', '名前のない流れ');
  return {
    version: FLOW_VERSION,
    name: str(raw.name, fallback) || fallback,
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
