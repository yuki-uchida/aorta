// Canvas: the view (pan, zoom, fit), the node cards, selection classes and the highlighted test node.

let cvEl = null;
let nodesLayer = null;
let gridDots = null;
const nodeEls = new Map();
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 2.5;
const FIT_PAD = 40;
const READABLE_ZOOM = 0.72;
const OPEN_ZOOM = 0.9;

function canvasRect() { return cvEl.getBoundingClientRect(); }

function applyView() {
  nodesLayer.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')';
  if (gridDots) gridDots.setAttribute('patternTransform', 'translate(' + view.x + ' ' + view.y + ') scale(' + view.k + ')');
  layoutEdges(null);
  const label = document.getElementById('zoom-label');
  if (label) label.textContent = Math.round(view.k * 100) + '%';
}

function zoomAt(px, py, k2) {
  k2 = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k2));
  const wx = (px - view.x) / view.k;
  const wy = (py - view.y) / view.k;
  view.k = k2;
  view.x = px - wx * k2;
  view.y = py - wy * k2;
  applyView();
}

function zoomBy(factor) {
  const r = canvasRect();
  zoomAt(r.width / 2, r.height / 2, view.k * factor);
}

function flowBounds() {
  if (!flow.nodes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of flow.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + nodeHeight(n));
  }
  return { minX: minX, minY: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

function fitZoomFor(b) {
  const r = canvasRect();
  const cw = r.width || 900, ch = r.height || 700;
  return Math.max(MIN_ZOOM, Math.min(1, Math.min((cw - FIT_PAD * 2) / b.w, (ch - FIT_PAD * 2) / b.h)));
}

// Whole flow inside the canvas with a margin on every side; never zooms in above 100 %.
function fitView() {
  closeTargetMenu();
  const r = canvasRect();
  const cw = r.width || 900, ch = r.height || 700;
  const b = flowBounds();
  if (!b) {
    view.k = 1;
    view.x = Math.round(cw / 2 - NODE_W / 2);
    view.y = Math.round(ch / 2 - 100);
    applyView();
    return;
  }
  view.k = fitZoomFor(b);
  view.x = Math.round(FIT_PAD + (cw - FIT_PAD * 2 - b.w * view.k) / 2 - b.minX * view.k);
  view.y = Math.round(FIT_PAD + (ch - FIT_PAD * 2 - b.h * view.k) / 2 - b.minY * view.k);
  applyView();
}

// Opening view: a flow that fits readably is shown whole (up to 100 %); a big flow starts at
// its start node at 90 %, readable at once, and Show all shows the rest.
function frameFlow() {
  const b = flowBounds();
  if (!b) { fitView(); return; }
  if (fitZoomFor(b) >= READABLE_ZOOM) { fitView(); return; }
  closeTargetMenu();
  const r = canvasRect();
  const cw = r.width || 900, ch = r.height || 700;
  const start = nodeById(flow, flow.start);
  if (!start) { fitView(); return; }
  view.k = OPEN_ZOOM;
  view.x = Math.round(Math.min(80, cw * 0.1) - start.x * view.k);
  view.y = Math.round(ch / 2 - (start.y + nodeHeight(start) / 2) * view.k);
  applyView();
}

function nodeScreenRect(n) {
  return { x: view.x + n.x * view.k, y: view.y + n.y * view.k, w: NODE_W * view.k, h: nodeHeight(n) * view.k };
}

// Bring a node into the canvas view by the shortest pan, with a margin; used by the test run.
function revealNode(id) {
  const n = nodeById(flow, id);
  if (!n) return;
  const r = canvasRect();
  const s = nodeScreenRect(n);
  const m = 70;
  const panel = typeof tryPanelOpen !== 'undefined' && tryPanelOpen ? 350 : 0;
  if (s.x < m || s.y < m || s.x + s.w > r.width - m - panel || s.y + s.h > r.height - m) {
    const cx = (r.width - panel) / 2;
    view.x = Math.round(cx - (n.x + NODE_W / 2) * view.k);
    view.y = Math.round(r.height / 2 - (n.y + nodeHeight(n) / 2) * view.k);
    applyView();
  }
}

function setTryNode(id) {
  tryNodeId = id || null;
  for (const [nid, rec] of nodeEls) {
    const on = nid === tryNodeId;
    rec.el.classList.toggle('try-current', on);
    rec.tryTag.hidden = !on;
  }
  if (tryNodeId) revealNode(tryNodeId);
}

// ---- text shown on the cards ----

function secText(ms) {
  const v = Number(ms) || 0;
  const number = v % 1000 === 0 ? String(v / 1000) : (v / 1000).toFixed(1);
  return number + L(v === 1 ? ' second' : ' seconds', '秒');
}

function caseSummary(c) {
  const v = c.variable.trim() || '?';
  const vals = c.values || [];
  const v0 = (vals[0] || '').trim() || '?';
  const many = vals.map(function (s) { return s.trim(); }).filter(Boolean).join(L(', ', '・')) || '?';
  if (c.test === 'visits') return L('Reached this node ' + v0 + ' or more times', 'このノードに ' + v0 + ' 回以上来たとき');
  if (c.test === 'exists') return L('"' + v + '" has a value', '「' + v + '」に値があるとき');
  if (c.test === 'equals') return L('"' + v + '" equals one of ' + many, '「' + v + '」が ' + many + ' のどれかと同じ');
  if (c.test === 'contains') return L('"' + v + '" contains ' + many, '「' + v + '」に ' + many + ' を含む');
  if (c.test === 'less') return L('"' + v + '" is less than ' + v0, '「' + v + '」が ' + v0 + ' より小さい');
  if (c.test === 'greater') return L('"' + v + '" is greater than ' + v0, '「' + v + '」が ' + v0 + ' より大きい');
  return c.test ? L('(unknown comparison: ' + c.test + ')', '（知らない比べ方: ' + c.test + '）') : '';
}

function previewOf(n) {
  switch (n.type) {
    case 'say': return { text: n.text.trim() ? n.text : L('(nothing to say)', '（話す文が空です）'), muted: !n.text.trim() };
    case 'end': return { text: n.text.trim() ? n.text : L('(ends without saying anything)', '（何も言わずに終わる）'), muted: !n.text.trim() };
    case 'listen': {
      const v = n.variable.trim() || L('(no variable)', '（変数なし）');
      return { text: L('Store in "' + v + '", silence after ' + secText(n.silence_ms), '「' + v + '」に入れる ・ 黙って ' + secText(n.silence_ms)), muted: !n.variable.trim() };
    }
    case 'model': {
      const t = n.instructions.replace(/\s+/g, ' ').trim();
      return { text: t || L('(instructions for AI are empty)', '（AIへの指示が空です）'), muted: !t };
    }
    case 'branch': {
      if (!n.cases.length) return { text: L('(no conditions)', '（条件がありません）'), muted: true };
      const extra = n.cases.length > 1 ? L(' and ' + (n.cases.length - 1) + ' more', '　ほか' + (n.cases.length - 1) + '件') : '';
      return { text: caseSummary(n.cases[0]) + extra, muted: false };
    }
    case 'call': {
      const url = n.url.trim();
      return { text: (n.method.trim() || '?') + ' ' + (url || L('(URL is empty)', '（URLが空です）')), muted: !url };
    }
    default: return { text: '', muted: false };
  }
}

// ---- node elements ----

function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function iconSvg(symbolId, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls || 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', '#' + symbolId);
  svg.appendChild(use);
  return svg;
}

function nodeSig(n) {
  const ps = portsOf(n);
  return n.type + '|' + n.id + '|' + ps.map(function (p) { return p.port; }).join(',');
}

function buildNodeEl(n) {
  const box = el('div', 'node');
  box.tabIndex = 0;
  box.setAttribute('role', 'group');
  const head = el('div', 'node-head');
  head.appendChild(iconSvg('ic-' + n.type, 'ico node-icon'));
  const title = el('span', 'node-title');
  const badge = el('span', 'node-badge');
  badge.hidden = true;
  const start = el('span', 'node-start');
  start.textContent = L('Start', '開始');
  const tryTag = el('span', 'try-tag');
  tryTag.textContent = L('Trial run active', '試し運転中');
  tryTag.hidden = true;
  head.appendChild(title);
  head.appendChild(tryTag);
  head.appendChild(badge);
  head.appendChild(start);
  const prev = el('div', 'node-preview');
  const ports = el('div', 'node-ports');
  const rows = [];
  for (const p of portsOf(n)) {
    const row = el('div', 'port-row');
    row.dataset.port = p.port;
    const label = el('span', 'port-label');
    const tag = el('span', 'port-tag');
    const dot = el('span', 'port-dot');
    dot.dataset.port = p.port;
    row.appendChild(label);
    row.appendChild(tag);
    row.appendChild(dot);
    ports.appendChild(row);
    rows.push({ port: p, row: row, label: label, tag: tag, dot: dot });
  }
  box.appendChild(head);
  box.appendChild(prev);
  box.appendChild(ports);
  return { el: box, title: title, prev: prev, badge: badge, start: start, tryTag: tryTag, rows: rows, sig: '' };
}

function refreshNodeEl(n) {
  let rec = nodeEls.get(n.id);
  const sig = nodeSig(n);
  if (!rec || rec.sig !== sig) {
    if (rec) rec.el.remove();
    rec = buildNodeEl(n);
    rec.sig = sig;
    nodeEls.set(n.id, rec);
    nodesLayer.appendChild(rec.el);
  }
  const ps = problemsForNode(problemList, n.id);
  rec.el.className = 'node type-' + n.type + (sel.has(n.id) ? ' sel' : '') + (n.id === flow.start ? ' is-start' : '') +
    (tryNodeId === n.id ? ' try-current' : '');
  rec.el.dataset.id = n.id;
  rec.el.style.transform = 'translate(' + n.x + 'px,' + n.y + 'px)';
  rec.title.textContent = n.title || L('(no name)', '（名前なし）');
  rec.title.classList.toggle('muted', !n.title.trim());
  const pv = previewOf(n);
  rec.prev.textContent = pv.text;
  rec.prev.classList.toggle('muted', pv.muted);
  rec.start.hidden = n.id !== flow.start;
  rec.tryTag.hidden = tryNodeId !== n.id;
  const sevNode = worstSeverity(ps);
  rec.badge.hidden = !sevNode;
  rec.badge.className = 'node-badge ' + (sevNode || '');
  rec.badge.textContent = '!';
  rec.badge.title = ps.map(function (p) { return p.text; }).join('\n');
  const nodeTitle = n.title || L('(no name)', '名前なし');
  const sevText = sevNode ? L(' (' + ps.length + (ps.length === 1 ? ' problem' : ' problems') + ')', '（問題' + ps.length + '件）') : '';
  rec.el.setAttribute('aria-label', L(TYPE_MAP[n.type].name + ': ' + nodeTitle + sevText, TYPE_MAP[n.type].name + '：' + nodeTitle + (sevNode ? '（問題' + ps.length + '件）' : '')));
  for (const r of rec.rows) {
    const portProblems = ps.filter(function (p) { return p.port === r.port.port; });
    const connected = !!edgeTarget(flow, n.id, r.port.port);
    const sev = worstSeverity(portProblems) || (connected ? '' : (isOpenPort(r.port.port) ? 'warning' : 'error'));
    r.row.className = 'port-row' + (sev ? ' has-' + sev : '') + (connected ? ' connected' : ' unconnected');
    r.label.textContent = r.port.label;
    r.tag.textContent = !connected ? L('Not connected', '未接続') : (portProblems.length ? L('Problem', '問題') : '');
    r.tag.hidden = !r.tag.textContent;
    r.dot.title = connected ? L('Drag to change the target', 'ドラッグしてつなぎ先を変える') : L('Drag to connect', 'ドラッグしてつなぐ');
    r.dot.setAttribute('aria-label', L('Exit "' + r.port.label + '"' + (connected ? '' : ' (not connected)'), '出口「' + r.port.label + '」' + (connected ? '' : '（未接続）')));
  }
}

function renderNodes() {
  const ids = new Set();
  for (const n of flow.nodes) {
    ids.add(n.id);
    refreshNodeEl(n);
    const rec = nodeEls.get(n.id);
    if (nodesLayer.lastChild !== rec.el) nodesLayer.appendChild(rec.el);
  }
  for (const [id, rec] of nodeEls) {
    if (!ids.has(id)) { rec.el.remove(); nodeEls.delete(id); }
  }
  const hint = document.getElementById('empty-hint');
  if (hint) hint.hidden = flow.nodes.length > 0;
}

function refreshAllNodeCards() {
  for (const n of flow.nodes) refreshNodeEl(n);
}

function renderAll() {
  renderNodes();
  renderEdges();
  applyView();
}

// ---- selection ----

function syncSelClasses() {
  for (const [id, rec] of nodeEls) rec.el.classList.toggle('sel', sel.has(id));
}

function selectionChanged() {
  if (typeof renderInspector === 'function') renderInspector();
  if (typeof updateToolbar === 'function') updateToolbar();
}

function selectOnly(id) {
  sel.clear();
  if (id) sel.add(id);
  selEdge = null;
  syncSelClasses();
  applyEdgeSelection();
  selectionChanged();
}

function toggleSel(id) {
  if (sel.has(id)) sel.delete(id); else sel.add(id);
  selEdge = null;
  syncSelClasses();
  applyEdgeSelection();
  selectionChanged();
}

function selectEdge(key) {
  sel.clear();
  selEdge = key;
  syncSelClasses();
  applyEdgeSelection();
  selectionChanged();
}

function clearSelection() {
  if (sel.size || selEdge) {
    sel.clear();
    selEdge = null;
    syncSelClasses();
    applyEdgeSelection();
    selectionChanged();
  }
}

// ---- canvas set-up ----

function initCanvas() {
  cvEl = document.getElementById('canvas');
  nodesLayer = document.getElementById('nodes');
  gridDots = document.getElementById('dots');
  cvEl.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    const r = canvasRect();
    const px = ev.clientX - r.left, py = ev.clientY - r.top;
    if (ev.ctrlKey || ev.metaKey) {
      const dy = Math.max(-120, Math.min(120, ev.deltaY));
      zoomAt(px, py, view.k * Math.exp(-dy * 0.0024));
    } else {
      view.x -= ev.deltaX;
      view.y -= ev.deltaY;
      applyView();
    }
  }, { passive: false });
  document.getElementById('zoom-in').addEventListener('click', function () { zoomBy(1.2); });
  document.getElementById('zoom-out').addEventListener('click', function () { zoomBy(1 / 1.2); });
  document.getElementById('zoom-fit').addEventListener('click', function () { fitView(); });
}
