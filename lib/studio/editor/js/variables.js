// Variables: where each one is set and used, and the {{variable}} helper shared by every text field.

const VAR_RE = /\{\{([^{}]*)\}\}/g;

function scanVars(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  VAR_RE.lastIndex = 0;
  let m;
  while ((m = VAR_RE.exec(text)) !== null) {
    const name = m[1];
    if (name) out.push(name);
  }
  return out;
}

// The text of a node that may use {{variable}}, with a human name for the place it appears in.
function templateFields(n) {
  const out = [];
  if (n.type === 'say') out.push({ what: L('Text to say', '話す文'), field: 'text', text: n.text });
  else if (n.type === 'end') out.push({ what: L('End text', '終わりの文'), field: 'text', text: n.text });
  else if (n.type === 'model') out.push({ what: L('Instructions for AI', 'AIへの指示'), field: 'instructions', text: n.instructions });
  else if (n.type === 'call') {
    out.push({ what: 'URL', field: 'url', text: n.url });
    out.push({ what: L('Body', '本文'), field: 'body', text: n.body });
    for (const hd of n.headers || []) out.push({ what: L('Header', 'ヘッダー'), field: 'headers', text: hd.value });
  }
  return out;
}

// Every place a variable is assigned, read or supplied from outside.
function variableReport(f) {
  const map = new Map();
  function entry(name) {
    if (!map.has(name)) map.set(name, { name: name, input: null, defs: [], uses: [] });
    return map.get(name);
  }
  for (const x of f.inputs) {
    if (!x.name.trim()) continue;
    entry(x.name.trim()).input = x;
  }
  for (const n of f.nodes) {
    const title = n.title || TYPE_MAP[n.type].name;
    if (n.type === 'listen' && n.variable.trim()) entry(n.variable.trim()).defs.push({ node: n.id, what: L('Heard words (' + title + ')', '相手の言葉（' + title + '）') });
    if (n.type === 'model') {
      for (const ex of n.exits) {
        for (const v of ex.variables) {
          if (v.name.trim()) entry(v.name.trim()).defs.push({ node: n.id, what: L('AI exit "' + (ex.label || '(no name)') + '"', 'AIの出口「' + (ex.label || '名前なし') + '」') });
        }
      }
    }
    if (n.type === 'call') {
      for (const s of n.save) {
        if (s.variable.trim()) entry(s.variable.trim()).defs.push({ node: n.id, what: L('Call result' + (s.path.trim() ? ' (' + s.path.trim() + ')' : ' (whole body)'), '問い合わせの結果' + (s.path.trim() ? '（' + s.path.trim() + '）' : '（本文全体）')) });
      }
    }
    if (n.type === 'branch') {
      for (const c of n.cases) {
        if (c.test !== 'visits' && c.variable.trim()) entry(c.variable.trim()).uses.push({ node: n.id, what: L('Condition "' + (c.label || '(no name)') + '"', '条件「' + (c.label || '名前なし') + '」') });
      }
    }
    for (const tf of templateFields(n)) {
      for (const name of scanVars(tf.text)) entry(name).uses.push({ node: n.id, what: L(tf.what + ' (' + title + ')', tf.what + '（' + title + '）') });
    }
  }
  const out = [];
  for (const e of map.values()) {
    let state = 'ok';
    if (e.input && !e.defs.length) state = 'input';
    else if (!e.input && !e.defs.length) state = 'missing';
    else if (!e.uses.length) state = 'unused';
    out.push({ name: e.name, input: e.input, defs: e.defs, uses: e.uses, state: state });
  }
  out.sort(function (a, b) {
    if ((a.input !== null) !== (b.input !== null)) return a.input !== null ? -1 : 1;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
  return out;
}

// Names offered by the {{ helper and the insert button: outside inputs first, then assigned variables.
function varChoices(f) {
  const out = [];
  const seen = new Set();
  for (const rep of variableReport(f)) {
    if (rep.state === 'missing') continue;
    if (seen.has(rep.name)) continue;
    seen.add(rep.name);
    let hint;
    if (rep.input) hint = L('Input from outside' + (rep.input.example ? ', example: ' + rep.input.example : ''), '外から入る値' + (rep.input.example ? '　例: ' + rep.input.example : ''));
    else hint = rep.defs.length ? L('Set by: ' + rep.defs[0].what, '代入: ' + rep.defs[0].what) : '';
    out.push({ name: rep.name, hint: hint });
  }
  return out;
}

// ---- the popover shared by typing {{ and the insert button ----

const varPop = { field: null, start: 0, end: 0, items: [], active: -1 };

function varPopEl() { return document.getElementById('varpop'); }

function varQueryAt(field) {
  const pos = field.selectionStart;
  if (pos === null || pos === undefined) return null;
  const before = field.value.slice(0, pos);
  const open = before.lastIndexOf('{{');
  if (open < 0) return null;
  const close = before.lastIndexOf('}}');
  if (close > open) return null;
  const query = before.slice(open + 2, pos);
  if (query.length > 40 || /[\n{}]/.test(query)) return null;
  return { start: open, end: pos, query: query };
}

function varPopRender() {
  const pop = varPopEl();
  if (!pop) return;
  while (pop.firstChild) pop.removeChild(pop.firstChild);
  pop.hidden = !varPop.field;
  if (!varPop.field) return;
  if (!varPop.items.length) {
    const empty = document.createElement('div');
    empty.className = 'pop-empty';
    empty.textContent = L('No variables are available. Create one in a Listen node or an exit of a node handled by AI.', '使える変数がありません。「聞く」や「AIに任せる」の出口で変数を作れます。');
    pop.appendChild(empty);
    return;
  }
  varPop.items.forEach(function (it, i) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pop-item' + (i === varPop.active ? ' active' : '');
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', i === varPop.active ? 'true' : 'false');
    const name = document.createElement('b');
    name.textContent = '{{' + it.name + '}}';
    const hint = document.createElement('span');
    hint.textContent = it.hint;
    b.appendChild(name);
    b.appendChild(hint);
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { varAccept(it.name); });
    pop.appendChild(b);
  });
  const cur = pop.querySelector('.pop-item.active');
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
}

function varPopPlace(field) {
  const pop = varPopEl();
  if (!pop) return;
  const r = field.getBoundingClientRect();
  pop.style.left = '0px';
  pop.style.top = '0px';
  const w = 300;
  const h = pop.offsetHeight || 160;
  let left = r.left;
  if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - w);
  let top = r.bottom + 4;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}

function varPopFilter(query) {
  const all = varChoices(flow);
  const q = String(query || '').trim().toLowerCase();
  if (!q) return all;
  return all.filter(function (x) { return x.name.toLowerCase().indexOf(q) >= 0 || x.hint.toLowerCase().indexOf(q) >= 0; });
}

function varPopOpen(field, start, end, query) {
  varPop.field = field;
  varPop.start = start;
  varPop.end = end;
  varPop.items = varPopFilter(query);
  varPop.active = varPop.items.length ? 0 : -1;
  varPopRender();
  varPopPlace(field);
}

function closeVarPop() {
  varPop.field = null;
  varPop.active = -1;
  varPopRender();
}

// Called after every edit of a variable-capable text field while the caret sits inside an open {{.
function varPopTyping(field) {
  const at = varQueryAt(field);
  if (!at) { if (varPop.field === field) closeVarPop(); return; }
  varPopOpen(field, at.start, at.end, at.query);
}

// Called by the insert button; the caret stays where it was last put in the field.
function varPopInsert(field) {
  let start = field.selectionStart;
  let end = field.selectionEnd;
  if (field.dataset.focused !== '1' || start === null || start === undefined) {
    start = field.value.length;
    end = start;
  }
  varPopOpen(field, start, end, '');
  field.focus();
}

function varAccept(name) {
  const field = varPop.field;
  if (!field) return;
  const ins = '{{' + name + '}}';
  const val = field.value;
  const a = Math.min(varPop.start, val.length);
  const b = Math.min(Math.max(varPop.end, a), val.length);
  field.value = val.slice(0, a) + ins + val.slice(b);
  const caret = a + ins.length;
  closeVarPop();
  field.focus();
  if (field.setSelectionRange) field.setSelectionRange(caret, caret);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

// Returns true when the key was used by the open popover.
function varPopKey(e) {
  if (!varPop.field) return false;
  const k = e.key;
  if (k === 'Escape') { e.preventDefault(); const fld = varPop.field; closeVarPop(); fld.focus(); return true; }
  if (!varPop.items.length) return false;
  if (k === 'ArrowDown' || k === 'ArrowUp') {
    e.preventDefault();
    const n = varPop.items.length;
    varPop.active = (varPop.active + (k === 'ArrowDown' ? 1 : -1) + n) % n;
    varPopRender();
    return true;
  }
  if (k === 'Enter' || k === 'Tab') {
    e.preventDefault();
    const it = varPop.items[varPop.active < 0 ? 0 : varPop.active];
    if (it) varAccept(it.name);
    return true;
  }
  return false;
}
