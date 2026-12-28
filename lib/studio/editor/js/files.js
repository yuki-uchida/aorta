// Saving, loading and listing flows over the HTTP API, or in localStorage when there is no server;
// also the problems list, import, export and the small notices.

const LS_KEY = 'studio.editor.v1';
const LS_LAST = 'studio.editor.last';
const SAVE_DELAY = 700;

let offline = false;
let flowsList = [];
let currentId = '';
let savedJson = '';
let serverProblems = [];
let saveTimer = 0;
let saveInFlight = 0;
let savePromise = null;
let saveQueued = false;
let saveFailed = false;
let loadSeq = 0;
let localDoc = { currentId: '', flows: [] };
let problemsOpen = false;
let toastTimer = 0;

function newFlowId() {
  const used = new Set();
  for (const f of flowsList) used.add(f.id);
  for (const f of localDoc.flows) used.add(f.id);
  let id;
  do { id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); } while (used.has(id));
  return id;
}

function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function lsSet(key, val) { try { localStorage.setItem(key, val); return true; } catch (e) { return false; } }

function loadLocalDoc() {
  const raw = lsGet(LS_KEY);
  if (!raw) { localDoc = { currentId: '', flows: [] }; return; }
  try {
    const d = JSON.parse(raw);
    const flows = [];
    if (d && Array.isArray(d.flows)) {
      for (const f of d.flows) {
        if (f && typeof f.id === 'string' && f.flow) flows.push({ id: f.id, name: str(f.name), flow: f.flow });
      }
    }
    localDoc = { currentId: str(d && d.currentId), flows: flows };
  } catch (e) {
    localDoc = { currentId: '', flows: [] };
  }
}

function saveLocalDoc() {
  return lsSet(LS_KEY, JSON.stringify({ version: 1, currentId: localDoc.currentId, flows: localDoc.flows }));
}

async function api(method, path, body) {
  const opt = { method: method, headers: {} };
  if (body !== undefined && body !== null) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch('/api/' + path, opt);
  if (!res.ok) throw new Error(L('The server returned ' + res.status + '.', 'サーバーが ' + res.status + ' を返しました'));
  const text = await res.text();
  if (!text) return null;
  return JSON.parse(text);
}

function showBanner(reason) {
  const banner = document.getElementById('offline-banner');
  if (banner) { banner.textContent = reason; banner.hidden = false; }
}

function hideBanner() {
  const banner = document.getElementById('offline-banner');
  if (banner) { banner.textContent = ''; banner.hidden = true; }
}

function goOffline(reason) {
  offline = true;
  showBanner(reason);
  document.body.classList.add('offline');
}

// ---- status shown in the top bar ----

function isDirty() { return serializeFlow(flow) !== savedJson; }

function updateSaveStatus() {
  const el = document.getElementById('save-state');
  if (!el) return;
  const dirty = isDirty();
  el.classList.toggle('dirty', dirty || saveFailed);
  el.classList.toggle('clean', !dirty && !saveFailed);
  if (saveFailed) el.textContent = L('Could not save to the server (a copy is kept on this device).', 'サーバーに保存できませんでした（この端末に控えあり）');
  else if (dirty) el.textContent = L('Not saved', '保存していません');
  else if (offline) el.textContent = L('Saved (this device only)', '保存しました（この端末のみ）');
  else el.textContent = L('Saved', '保存しました');
}

function updateFlowsSelect() {
  const selEl = document.getElementById('flows-select');
  if (!selEl) return;
  const opts = [];
  let found = false;
  for (const f of flowsList) {
    const name = f.id === currentId ? flow.name : f.name;
    if (f.id === currentId) found = true;
    opts.push({ id: f.id, name: name || L('Untitled flow', '名前のない流れ') });
  }
  if (!found && currentId) opts.push({ id: currentId, name: flow.name || L('Untitled flow', '名前のない流れ') });
  while (selEl.firstChild) selEl.removeChild(selEl.firstChild);
  for (const o of opts) {
    const op = document.createElement('option');
    op.value = o.id;
    op.textContent = o.name;
    selEl.appendChild(op);
  }
  selEl.value = currentId;
  const topEl = document.getElementById('flow-name');
  if (topEl && document.activeElement !== topEl && topEl.value !== flow.name) topEl.value = flow.name;
  const titleName = flow.name || L('Flow', '流れ');
  document.title = L(titleName + ' — Agent builder', (flow.name || '流れ') + ' — エージェントビルダー');
}

// ---- dirty tracking + debounced save ----

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(function () { saveTimer = 0; saveFlowNow(); }, SAVE_DELAY);
}

async function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
  if (savePromise) {
    if (isDirty()) saveQueued = true;
    await savePromise;
    return;
  }
  if (isDirty() || offline) await saveFlowNow();
}

function saveLocally(asBackup) {
  const body = serializeFlow(flow);
  const idx = localDoc.flows.findIndex(function (f) { return f.id === currentId; });
  const entry = { id: currentId, name: flow.name, flow: JSON.parse(body) };
  if (idx >= 0) localDoc.flows[idx] = entry; else localDoc.flows.push(entry);
  localDoc.currentId = currentId;
  const ok = saveLocalDoc();
  if (ok) {
    if (!asBackup) {
      savedJson = body;
      serverProblems = [];
    }
    updateSaveStatus();
  } else {
    notify(L('Could not save on this device (storage may be full).', 'この端末に保存できませんでした（保存容量がいっぱいの可能性があります）。'));
    updateSaveStatus();
  }
  return ok;
}

async function runSaveLoop() {
  do {
    saveQueued = false;
    const body = serializeFlow(flow);
    const idAtSend = currentId;
    if (body === savedJson) { updateSaveStatus(); break; }
    const seq = ++saveInFlight;
    let resp;
    try {
      resp = await api('PUT', 'flows/' + encodeURIComponent(idAtSend), body);
    } catch (err) {
      saveFailed = true;
      showBanner(L(
        'Could not save to the server, so a copy was kept on this device. The next save will try again.' + (err && err.message ? ' (' + err.message + ')' : ''),
        'サーバーに保存できないため、この端末に控えを保存しました。次の保存でやり直します。' + (err && err.message ? '（' + err.message + '）' : ''),
      ));
      if (currentId === idAtSend) {
        saveLocally(true);
        recomputeProblems();
        updateProblemsUI();
        refreshAllNodeCards();
        refreshInspectorMarks();
      }
      updateSaveStatus();
      break;
    }
    const sentName = flowNameOf(body);
    const entry = flowsList.find(function (f) { return f.id === idAtSend; });
    if (entry) entry.name = sentName; else flowsList.push({ id: idAtSend, name: sentName });
    if (saveFailed) {
      saveFailed = false;
      hideBanner();
    }
    if (currentId !== idAtSend) { updateFlowsSelect(); break; }
    if (seq !== saveInFlight) continue;
    savedJson = body;
    const stillDirty = serializeFlow(flow) !== savedJson;
    serverProblems = stillDirty ? [] : (resp && Array.isArray(resp.problems) ? resp.problems.map(cleanProblem).filter(Boolean) : []);
    lsSet(LS_LAST, currentId);
    recomputeProblems();
    updateProblemsUI();
    refreshAllNodeCards();
    refreshInspectorMarks();
    updateFlowsSelect();
    updateSaveStatus();
    if (stillDirty) saveQueued = true;
  } while (saveQueued && !offline);
}

async function saveFlowNow() {
  if (offline) { saveLocally(false); recomputeProblems(); updateProblemsUI(); refreshAllNodeCards(); refreshInspectorMarks(); return; }
  if (savePromise) {
    saveQueued = true;
    return savePromise;
  }
  const p = runSaveLoop();
  savePromise = p;
  try { await p; }
  finally {
    if (savePromise === p) savePromise = null;
  }
}

function flowNameOf(json) {
  try { return str(JSON.parse(json).name) || L('Untitled flow', '名前のない流れ'); } catch (e) { return flow.name; }
}

// ---- opening a flow in the editor ----

function showFlow(f, id, saved) {
  stopTryout();
  flow = f;
  currentId = id;
  sel.clear();
  selEdge = null;
  serverProblems = [];
  savedJson = saved ? serializeFlow(flow) : '';
  histInit();
  if (document.getElementById('inspector-body')) { inspKeyMem = '__new__'; }
  recomputeProblems();
  renderAll();
  frameFlow();
  renderInspector();
  updateProblemsUI();
  updateFlowsSelect();
  updateToolbar();
  updateSaveStatus();
  if (!saved) scheduleSave();
}

async function openFlowById(id, originId, originJson, reqSeq) {
  const seq = reqSeq === undefined ? ++loadSeq : reqSeq;
  let f;
  if (offline) {
    const entry = localDoc.flows.find(function (x) { return x.id === id; });
    if (!entry) throw new Error(L('This flow is not saved on this device.', 'この端末に保存されていません。'));
    f = normalizeFlow(entry.flow);
  } else {
    const raw = await api('GET', 'flows/' + encodeURIComponent(id));
    if (seq !== loadSeq) return false;
    if (originId !== undefined && currentId === originId && serializeFlow(flow) !== originJson) {
      notify(L('Stopped switching because the flow was edited while loading.', '読み込み中に編集したため、切り替えを止めました。'));
      updateFlowsSelect();
      scheduleSave();
      return false;
    }
    f = normalizeFlow(raw);
  }
  if (seq !== loadSeq) return false;
  showFlow(f, id, true);
  if (offline) { localDoc.currentId = id; saveLocalDoc(); } else lsSet(LS_LAST, id);
  return true;
}

async function switchFlow(id) {
  if (!id || id === currentId) return;
  const seq = ++loadSeq;
  const originId = currentId;
  try { await flushSave(); } catch (e) { /* backup handled inside saveFlowNow */ }
  if (seq !== loadSeq) return;
  const originJson = serializeFlow(flow);
  try { await openFlowById(id, originId, originJson, seq); }
  catch (err) {
    if (seq !== loadSeq) return;
    notify(L('Could not open the flow: ' + err.message, '流れを開けませんでした: ' + err.message));
    updateFlowsSelect();
  }
}

function chooseInitialLocalFlow() {
  const t = TEMPLATES[0];
  const f = t.build();
  const id = newFlowId();
  localDoc.flows.push({ id: id, name: f.name, flow: JSON.parse(serializeFlow(f)) });
  localDoc.currentId = id;
  saveLocalDoc();
  showFlow(f, id, true);
}

async function initStore() {
  loadLocalDoc();
  if (location.protocol === 'file:') {
    goOffline(L('The page was opened directly in the browser, so it cannot reach the server. It saves on this device (browser) instead.', 'ブラウザで直接開いているため、サーバーに接続できません。この端末（ブラウザ）に保存します。'));
    if (localDoc.currentId && localDoc.flows.some(function (f) { return f.id === localDoc.currentId; })) {
      await openFlowById(localDoc.currentId);
    } else chooseInitialLocalFlow();
    return;
  }
  try {
    const list = await api('GET', 'flows');
    if (!Array.isArray(list)) throw new Error(L('The flow list has the wrong shape.', '一覧の形が正しくありません'));
    flowsList = list.filter(function (x) { return isObj(x) && typeof x.id === 'string'; })
      .map(function (x) { return { id: x.id, name: str(x.name) || L('Untitled flow', '名前のない流れ') }; });
  } catch (err) {
    goOffline(L(
      'Cannot reach the server, so flows are saved on this device (browser) instead.' + (err && err.message ? ' (' + err.message + ')' : ''),
      'サーバーに接続できないため、この端末（ブラウザ）に保存しています。' + (err && err.message ? '（' + err.message + '）' : ''),
    ));
    if (localDoc.currentId && localDoc.flows.some(function (f) { return f.id === localDoc.currentId; })) {
      await openFlowById(localDoc.currentId);
    } else chooseInitialLocalFlow();
    return;
  }
  const last = lsGet(LS_LAST);
  const pick = flowsList.find(function (f) { return f.id === last; }) || flowsList[0];
  if (pick) {
    try { await openFlowById(pick.id); return; }
    catch (err) { notify(L('Could not open the saved flow: ' + err.message, '保存された流れを開けませんでした: ' + err.message)); }
  }
  // No saved flow yet (or the first one is unreadable): start from the clinic template and save it.
  const f = TEMPLATES[0].build();
  const id = newFlowId();
  flowsList.push({ id: id, name: f.name });
  showFlow(f, id, false);
}

// ---- New: the three starting flows ----

let templatePending = false;

function openTemplateDialog() {
  const dlg = document.getElementById('template-dialog');
  const list = document.getElementById('template-list');
  while (list.firstChild) list.removeChild(list.firstChild);
  for (const t of TEMPLATES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tpl-card';
    b.dataset.template = t.key;
    const f = t.build();
    const nm = h('div', 'tpl-name', t.name);
    const ds = h('div', 'tpl-desc', t.desc);
    const meta = h('div', 'tpl-meta', L('Nodes: ' + f.nodes.length + ', edges: ' + f.edges.length, 'ノード ' + f.nodes.length + '個 ・ 線 ' + f.edges.length + '本'));
    b.appendChild(nm); b.appendChild(ds); b.appendChild(meta);
    b.addEventListener('click', function () { dlg.close(); createFromTemplate(t.key); });
    list.appendChild(b);
  }
  dlg.showModal();
}

async function createFromTemplate(key) {
  if (templatePending) return;
  templatePending = true;
  try {
    const t = TEMPLATES.find(function (x) { return x.key === key; });
    if (!t) return;
    loadSeq += 1;
    await flushSave();
    const f = t.build();
    const id = newFlowId();
    if (offline) {
      localDoc.flows.push({ id: id, name: f.name, flow: JSON.parse(serializeFlow(f)) });
      localDoc.currentId = id;
      saveLocalDoc();
      showFlow(f, id, true);
    } else {
      showFlow(f, id, false);
    }
  } finally { templatePending = false; }
}

// ---- problems list ----

function recomputeProblems() {
  const local = localProblems(flow);
  problemList = mergeProblems(local, offline ? [] : serverProblems);
}

function updateProblemsUI() {
  const btn = document.getElementById('problems-btn');
  const panel = document.getElementById('problems-panel');
  const counts = countProblems(problemList);
  if (!btn || !panel) return;
  btn.hidden = counts.total === 0;
  btn.classList.toggle('has-errors', counts.errors > 0);
  btn.classList.toggle('has-warnings', counts.errors === 0 && counts.warnings > 0);
  btn.setAttribute('aria-expanded', problemsOpen ? 'true' : 'false');
  const badge = document.getElementById('problems-chip');
  let txt = L(counts.total + (counts.total === 1 ? ' problem' : ' problems'), '問題 ' + counts.total + '件');
  if (counts.errors && counts.warnings) txt += L(' (errors: ' + counts.errors + ', warnings: ' + counts.warnings + ')', '（エラー ' + counts.errors + '・警告 ' + counts.warnings + '）');
  else if (counts.errors) txt += L(' (' + counts.errors + (counts.errors === 1 ? ' error' : ' errors') + ')', '（エラー）');
  else if (counts.warnings) txt += L(' (' + counts.warnings + (counts.warnings === 1 ? ' warning' : ' warnings') + ')', '（警告）');
  badge.textContent = txt;
  panel.hidden = !problemsOpen || counts.total === 0;
  if (!problemsOpen) return;
  while (panel.firstChild) panel.removeChild(panel.firstChild);
  for (const p of problemList) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'prob-item ' + p.severity;
    const dot = document.createElement('span');
    dot.className = 'prob-item-dot';
    dot.textContent = '!';
    const tx = document.createElement('span');
    tx.className = 'prob-item-text';
    tx.textContent = (p.severity === 'warning' ? L('Warning: ', '警告: ') : '') + p.text;
    b.appendChild(dot);
    b.appendChild(tx);
    const n = p.node ? nodeById(flow, p.node) : null;
    if (n) {
      const where = document.createElement('span');
      where.className = 'prob-item-node';
      where.textContent = n.title || TYPE_MAP[n.type].name;
      b.appendChild(where);
    }
    b.addEventListener('click', function () {
      if (p.node && nodeById(flow, p.node)) {
        selectOnly(p.node);
        revealNode(p.node);
      } else {
        clearSelection();
      }
      const marked = document.querySelector('#inspector-body .has-error, #inspector-body .has-warning');
      if (marked && marked.scrollIntoView) marked.scrollIntoView({ block: 'nearest' });
    });
    panel.appendChild(b);
  }
}

function toggleProblems() {
  problemsOpen = !problemsOpen;
  updateProblemsUI();
}

// ---- import and export dialogs ----

function openExportDialog() {
  const dlg = document.getElementById('export-dialog');
  const area = document.getElementById('export-text');
  area.value = JSON.stringify(flow, null, 2);
  document.getElementById('export-msg').textContent = '';
  dlg.showModal();
}

function safeFileName(name) {
  const s = String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim();
  return (s || 'flow') + '.json';
}

function downloadExport() {
  const area = document.getElementById('export-text');
  const blob = new Blob([area.value + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(flow.name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  document.getElementById('export-msg').textContent = L('Download started.', 'ダウンロードを始めました。');
}

async function copyExport() {
  const area = document.getElementById('export-text');
  const msg = document.getElementById('export-msg');
  let ok = false;
  try { await navigator.clipboard.writeText(area.value); ok = true; } catch (e) { ok = false; }
  if (!ok) {
    area.focus();
    area.select();
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  }
  msg.textContent = ok ? L('Copied.', 'コピーしました。') : L('Could not copy. Select the text and copy it by hand.', 'コピーできませんでした。文章を選んで手でコピーしてください。');
}

function openImportDialog() {
  const dlg = document.getElementById('import-dialog');
  document.getElementById('import-text').value = '';
  document.getElementById('import-file').value = '';
  document.getElementById('import-error').textContent = '';
  dlg.showModal();
}

async function importFromDialog() {
  const errEl = document.getElementById('import-error');
  const text = document.getElementById('import-text').value.trim();
  if (!text) { errEl.textContent = L('The JSON is empty. Paste it or choose a file.', 'JSONが空です。貼り付けるか、ファイルを選んでください。'); return; }
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) { errEl.textContent = L('Could not read it as JSON: ' + e.message, 'JSONとして読めませんでした: ' + e.message); return; }
  let f;
  try { f = normalizeFlow(parsed); }
  catch (e) { errEl.textContent = e.message; return; }
  document.getElementById('import-dialog').close();
  loadSeq += 1;
  await flushSave();
  const id = newFlowId();
  if (offline) {
    localDoc.flows.push({ id: id, name: f.name, flow: JSON.parse(serializeFlow(f)) });
    localDoc.currentId = id;
    saveLocalDoc();
    showFlow(f, id, true);
  } else {
    showFlow(f, id, false);
  }
  fitView();
  notify(offline ? L('Imported.', '読み込みました。') : L('Imported. It will be saved as a new flow.', '読み込みました。新しい流れとして保存します。'));
}

function initFiles() {
  document.getElementById('flows-select').addEventListener('change', function (ev) { switchFlow(ev.target.value); });
  document.getElementById('problems-btn').addEventListener('click', toggleProblems);
  document.getElementById('export-download').addEventListener('click', downloadExport);
  document.getElementById('export-copy').addEventListener('click', copyExport);
  const file = document.getElementById('import-file');
  file.addEventListener('change', function () {
    const f = file.files && file.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = function () { document.getElementById('import-text').value = String(reader.result || ''); document.getElementById('import-error').textContent = ''; };
    reader.onerror = function () { document.getElementById('import-error').textContent = L('Could not read the file.', 'ファイルを読めませんでした。'); };
    reader.readAsText(f);
  });
}
