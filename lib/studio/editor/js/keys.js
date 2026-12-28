// Keyboard: shortcuts never fire while typing in a field or during Japanese input.
// Everything is reachable without a mouse: Tab order, Enter on a card, target selects in the panel.

function isFieldTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
  return !!t.isContentEditable;
}

function dialogIsOpen() { return !!document.querySelector('dialog[open]'); }

function focusFirstInspectorField() {
  const f = document.querySelector('#inspector-body input:not([type=hidden]), #inspector-body textarea, #inspector-body select');
  if (f) { f.focus({ preventScroll: true }); if (f.select) { try { f.select(); } catch (e) { /* not selectable */ } } }
}

function onKeyDown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  if (dialogIsOpen()) return;
  if (varPopKey(e)) return;
  if (menuKey(e)) return;
  if (e.key === 'Escape') {
    if (problemsOpen) { problemsOpen = false; updateProblemsUI(); return; }
    if (varPop.field) { closeVarPop(); return; }
    if (isFieldTarget(e.target)) { e.target.blur(); return; }
    if (sel.size || selEdge) { clearSelection(); return; }
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  // Undo and redo also work right after typing in a field, so one step covers the typed run.
  if (mod && !e.altKey && !readOnly && (key === 'z' || key === 'y')) {
    e.preventDefault();
    if (key === 'y' || e.shiftKey) doRedo(); else doUndo();
    return;
  }
  if (isFieldTarget(e.target)) return;
  if (readOnly) return;

  if (mod && !e.altKey) {
    let handled = true;
    if (key === 'c') copySelection();
    else if (key === 'x') cutSelection();
    else if (key === 'v') pasteSelection();
    else if (key === 'd') duplicateSelection();
    else if (key === 'a') selectAllNodes();
    else if (key === 's') { e.preventDefault(); flushSave(); notify(L('Tried to save.', '保存を試みました。')); return; }
    else if (key === '=' || key === '+') zoomBy(1.2);
    else if (key === '-' || key === '_') zoomBy(1 / 1.2);
    else if (key === '0') fitView();
    else handled = false;
    if (handled) e.preventDefault();
    return;
  }
  if (e.altKey) return;

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (sel.size || selEdge) { e.preventDefault(); deleteSelection(); }
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (!sel.size) return;
    e.preventDefault();
    const step = e.shiftKey ? 50 : 10;
    const dx = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
    const dy = e.key === 'ArrowUp' ? -step : (e.key === 'ArrowDown' ? step : 0);
    nudgeSelection(dx, dy);
    return;
  }
  if (e.key === 'Enter' && e.target && e.target.classList && e.target.classList.contains('node')) {
    e.preventDefault();
    selectOnly(e.target.dataset.id);
    focusFirstInspectorField();
    return;
  }
}

function initKeys() {
  window.addEventListener('keydown', onKeyDown);
}
