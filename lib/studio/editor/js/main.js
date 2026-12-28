// Shared state, editing actions (copy, paste, duplicate, delete, nudge, undo, redo),
// the top bar, dialogs and start-up.

let flow = blankFlow(L('New flow', '新しい流れ'));
let view = { x: 40, y: 40, k: 1 };
let sel = new Set();
let selEdge = null;
let tryNodeId = null;
let problemList = [];
let readOnly = false;
let clipboard = null;

function notify(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, 3400);
}

// ---- what the rest of the page calls after a change ----

function sanitizeSelection() {
  for (const id of Array.from(sel)) if (!nodeById(flow, id)) sel.delete(id);
  if (selEdge) {
    const exists = flow.edges.some(function (e) { return edgeKey(e.from, e.port) === selEdge; });
    if (!exists) selEdge = null;
  }
}

// A structural change: nodes, ports, edges, or a whole new flow. Rebuilds the canvas and the panel.
function afterStructure() {
  closeVarPop();
  serverProblems = [];
  sanitizeSelection();
  recomputeProblems();
  renderAll();
  renderInspector();
  updateProblemsUI();
  updateFlowsSelect();
  updateToolbar();
  updateSaveStatus();
  scheduleSave();
}

// A field edit: keeps the panel and its focus, refreshes cards, problem marks and the save timer.
function syncNameInputs() {
  const top = document.getElementById('flow-name');
  if (top && document.activeElement !== top && top.value !== flow.name) top.value = flow.name;
  const insp = document.querySelector('#inspector-body .field[data-node=""][data-field="name"] input');
  if (insp && document.activeElement !== insp && insp.value !== flow.name) insp.value = flow.name;
}

function afterContentEdit() {
  syncNameInputs();
  serverProblems = [];
  recomputeProblems();
  refreshAllNodeCards();
  refreshInspectorMarks();
  updateProblemsUI();
  updateFlowsSelect();
  updateToolbar();
  updateSaveStatus();
  scheduleSave();
}

// An edge was changed from a target select in the panel: keep the panel (and that select's focus)
// as it is, refresh the canvas, the problem marks and the save timer.
function afterEdgeEdit() {
  serverProblems = [];
  sanitizeSelection();
  recomputeProblems();
  renderAll();
  refreshInspectorMarks();
  updateProblemsUI();
  updateFlowsSelect();
  updateToolbar();
  updateSaveStatus();
  scheduleSave();
}

// Nodes were only moved.
function afterMove() {
  updateSaveStatus();
  updateToolbar();
  scheduleSave();
}

// ---- undo and redo ----

function adoptFlow(next) {
  closeVarPop();
  closeTargetMenu();
  flow = next;
  serverProblems = [];
  sanitizeSelection();
  recomputeProblems();
  renderAll();
  renderInspector();
  updateProblemsUI();
  updateFlowsSelect();
  updateToolbar();
  updateSaveStatus();
  scheduleSave();
}

function doUndo() {
  if (readOnly) return false;
  const next = histUndo(flow);
  if (!next) return false;
  adoptFlow(next);
  return true;
}

function doRedo() {
  if (readOnly) return false;
  const next = histRedo(flow);
  if (!next) return false;
  adoptFlow(next);
  return true;
}

// ---- selection actions ----

function deleteSelection() {
  if (readOnly) return false;
  if (selEdge) {
    const key = selEdge;
    histBefore(flow, null);
    flow.edges = flow.edges.filter(function (e) { return edgeKey(e.from, e.port) !== key; });
    selEdge = null;
    afterStructure();
    return true;
  }
  if (!sel.size) return false;
  histBefore(flow, null);
  const dead = new Set(sel);
  flow.nodes = flow.nodes.filter(function (n) { return !dead.has(n.id); });
  flow.edges = flow.edges.filter(function (e) { return !dead.has(e.from) && !dead.has(e.to); });
  if (dead.has(flow.start)) flow.start = flow.nodes.length ? flow.nodes[0].id : '';
  sel.clear();
  afterStructure();
  return true;
}

function selectionClipboard() {
  if (!sel.size) return null;
  const ids = new Set(sel);
  return {
    nodes: flow.nodes.filter(function (n) { return ids.has(n.id); }).map(function (n) { return JSON.parse(JSON.stringify(n)); }),
    edges: flow.edges.filter(function (e) { return ids.has(e.from) && ids.has(e.to); }).map(function (e) { return { from: e.from, port: e.port, to: e.to }; }),
    pastes: 0,
  };
}

function insertCopies(clip, dx, dy) {
  if (!clip || !clip.nodes.length) return;
  if (flow.nodes.length + clip.nodes.length > MAX_NODES) { notify(L('A flow can have at most ' + MAX_NODES + ' nodes.', 'ノードは' + MAX_NODES + '個までです。')); return; }
  histBefore(flow, null);
  const map = new Map();
  const fresh = [];
  for (const old of clip.nodes) {
    const id = newNodeId(flow.nodes.concat(fresh));
    const n = JSON.parse(JSON.stringify(old));
    n.id = id;
    n.x = old.x + dx;
    n.y = old.y + dy;
    map.set(old.id, id);
    fresh.push(n);
  }
  for (const e of clip.edges) {
    const from = map.get(e.from), to = map.get(e.to);
    if (from && to) flow.edges.push({ from: from, port: e.port, to: to });
  }
  for (const n of fresh) flow.nodes.push(n);
  if (!flow.start && fresh.length) flow.start = fresh[0].id;
  sel.clear();
  for (const n of fresh) sel.add(n.id);
  selEdge = null;
  afterStructure();
}

function duplicateSelection() {
  if (readOnly) return;
  const clip = selectionClipboard();
  if (!clip) return;
  insertCopies(clip, 40, 40);
}

function copySelection() {
  if (readOnly) return;
  const clip = selectionClipboard();
  if (!clip) return;
  clipboard = clip;
  const n = clip.nodes.length;
  notify(L('Copied ' + n + (n === 1 ? ' node.' : ' nodes.'), n + '個のノードをコピーしました。'));
}

function cutSelection() {
  if (readOnly) return;
  const clip = selectionClipboard();
  if (!clip) return;
  clipboard = clip;
  deleteSelection();
}

function pasteSelection() {
  if (readOnly || !clipboard) return;
  clipboard.pastes = (clipboard.pastes || 0) + 1;
  const off = 40 + ((clipboard.pastes - 1) % 5) * 24;
  insertCopies(clipboard, off, off);
}

function selectAllNodes() {
  if (readOnly) return;
  sel.clear();
  for (const n of flow.nodes) sel.add(n.id);
  selEdge = null;
  syncSelClasses();
  applyEdgeSelection();
  selectionChanged();
}

function nudgeSelection(dx, dy) {
  if (readOnly || !sel.size) return;
  histBefore(flow, 'nudge');
  const touched = new Set();
  for (const id of sel) {
    const n = nodeById(flow, id);
    if (!n) continue;
    n.x += dx;
    n.y += dy;
    touched.add(id);
    const rec = nodeEls.get(id);
    if (rec) rec.el.style.transform = 'translate(' + n.x + 'px,' + n.y + 'px)';
  }
  layoutEdges(touched);
  afterMove();
}

// ---- the top bar and dialogs ----

function updateToolbar() {
  const undo = document.getElementById('btn-undo');
  const redo = document.getElementById('btn-redo');
  if (!undo) return;
  undo.disabled = readOnly || !histCanUndo();
  redo.disabled = readOnly || !histCanRedo();
  document.getElementById('btn-new').disabled = readOnly;
  document.getElementById('btn-import').disabled = readOnly;
  document.body.classList.toggle('readonly', readOnly);
}

function initToolbar() {
  document.getElementById('btn-undo').addEventListener('click', doUndo);
  document.getElementById('btn-redo').addEventListener('click', doRedo);
  document.getElementById('btn-new').addEventListener('click', openTemplateDialog);
  document.getElementById('btn-import').addEventListener('click', openImportDialog);
  document.getElementById('btn-export').addEventListener('click', openExportDialog);
  const top = document.getElementById('flow-name');
  top.addEventListener('input', function () {
    histBefore(flow, 'flow|name');
    flow.name = top.value;
    afterContentEdit();
  });
}

function initDialogs() {
  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.addEventListener('click', function (ev) { if (ev.target === dlg) dlg.close(); });
    for (const b of dlg.querySelectorAll('[data-close]')) {
      b.addEventListener('click', function () { dlg.close(); });
    }
  }
  document.getElementById('import-run').addEventListener('click', importFromDialog);
}

function applyNarrow() {
  const mq = window.matchMedia('(max-width: 760px)');
  const set = function () {
    readOnly = mq.matches;
    closeVarPop();
    closeTargetMenu();
    if (readOnly && typeof stopVoice === 'function') stopVoice();
    updateToolbar();
    if (document.getElementById('inspector-body')) renderInspector();
  };
  set();
  if (mq.addEventListener) mq.addEventListener('change', set);
  else if (mq.addListener) mq.addListener(set);
}

async function main() {
  initCanvas();
  initDrag();
  initFiles();
  initTryout();
  initVoice();
  initDialogs();
  initKeys();
  initToolbar();
  applyNarrow();
  await initStore();
  updateToolbar();
}

main();
