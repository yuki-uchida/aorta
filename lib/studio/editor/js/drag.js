// Pointer work on the canvas and palette: pan, pinch, rubber-band select, node drag,
// edge drag from an exit, the menu that creates a connected node, and dragging from the palette.

const touches = new Map();
let drag = null;
let menuState = null;
let paletteDrag = null;
let suppressPaletteClick = false;

function initDrag() {
  cvEl.addEventListener('pointerdown', onCanvasDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  document.addEventListener('pointerdown', function (ev) {
    if (menuState && !(ev.target.closest && ev.target.closest('#node-menu'))) closeTargetMenu();
  }, true);
  for (const btn of document.querySelectorAll('.pal-item')) {
    const type = btn.dataset.type;
    btn.addEventListener('pointerdown', function (ev) { startPaletteDrag(ev, type); });
    btn.addEventListener('click', function () {
      if (suppressPaletteClick) { suppressPaletteClick = false; return; }
      addAtViewCenter(type);
    });
  }
}

function worldAt(clientX, clientY) {
  const r = canvasRect();
  return { x: (clientX - r.left - view.x) / view.k, y: (clientY - r.top - view.y) / view.k };
}

function onCanvasDown(ev) {
  const t = ev.target;
  const nodeEl = t.closest && t.closest('.node');
  const dot = t.closest && t.closest('.port-dot');
  if (dot && nodeEl) {
    ev.stopPropagation();
    if (readOnly) { selectOnly(nodeEl.dataset.id); return; }
    if (ev.button !== 0) return;
    ev.preventDefault();
    beginEdgeDrag(ev, nodeEl.dataset.id, dot.dataset.port);
    return;
  }
  if (nodeEl) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    onNodeDown(ev, nodeEl);
    return;
  }
  if (t.closest && t.closest('.canvas-ui')) return;
  if (ev.pointerType === 'touch') { touchDown(ev); return; }
  if (ev.button === 1) { ev.preventDefault(); beginPan(ev); return; }
  if (ev.button !== 0) return;
  ev.preventDefault();
  cvEl.focus({ preventScroll: true });
  if (ev.shiftKey && !readOnly) beginBand(ev); else beginPan(ev);
}

function beginPan(ev) {
  drag = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, moved: false, button: ev.button };
}

function beginBand(ev) {
  drag = { kind: 'band', sx: ev.clientX, sy: ev.clientY, base: new Set(sel), moved: false };
}

function touchDown(ev) {
  if (ev.isPrimary === false || touches.size === 0) cvEl.setPointerCapture && cvEl.setPointerCapture(ev.pointerId);
  touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (touches.size === 1) {
    drag = { kind: 'touch', id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, moved: false };
  } else if (touches.size === 2) {
    const ids = Array.from(touches.keys());
    const a = touches.get(ids[0]), b = touches.get(ids[1]);
    const r = canvasRect();
    const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    drag = {
      kind: 'pinch', ids: [ids[0], ids[1]], d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      k0: view.k, wx: (mid.x - view.x) / view.k, wy: (mid.y - view.y) / view.k,
    };
  }
}

function onNodeDown(ev, nodeEl) {
  const id = nodeEl.dataset.id;
  if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
    if (sel.has(id)) { toggleSel(id); return; }
    sel.add(id);
    selEdge = null;
    syncSelClasses();
    applyEdgeSelection();
    selectionChanged();
  } else if (!sel.has(id)) {
    selectOnly(id);
  } else if (selEdge) {
    selEdge = null;
    applyEdgeSelection();
    selectionChanged();
  }
  nodeEl.focus({ preventScroll: true });
  if (readOnly) return;
  const moved = [];
  const ids = new Set();
  for (const sid of sel) {
    const n = nodeById(flow, sid);
    if (n) { moved.push({ n: n, x0: n.x, y0: n.y }); ids.add(sid); }
  }
  drag = { kind: 'nodes', sx: ev.clientX, sy: ev.clientY, moved: moved, ids: ids, active: false };
}

function beginEdgeDrag(ev, from, port) {
  closeTargetMenu();
  selEdge = null;
  applyEdgeSelection();
  const w = worldAt(ev.clientX, ev.clientY);
  drag = { kind: 'edge', from: from, port: port, sx: ev.clientX, sy: ev.clientY, wx: w.x, wy: w.y, target: null, active: false };
}

function hoveredNode(clientX, clientY) {
  const hit = document.elementFromPoint(clientX, clientY);
  const nodeEl = hit && hit.closest ? hit.closest('.node') : null;
  return nodeEl ? nodeEl.dataset.id : null;
}

function setDropTarget(id, from) {
  for (const [nid, rec] of nodeEls) rec.el.classList.toggle('drop-target', !!id && nid === id && id !== from);
}

function onPointerMove(ev) {
  if (paletteDrag) { paletteMove(ev); return; }
  if (!drag) return;
  if (drag.kind === 'pan') {
    const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    applyView();
  } else if (drag.kind === 'touch') {
    if (!touches.has(ev.pointerId)) return;
    touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (drag.id !== ev.pointerId) return;
    const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    applyView();
  } else if (drag.kind === 'pinch') {
    if (!touches.has(ev.pointerId)) return;
    touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const a = touches.get(drag.ids[0]), b = touches.get(drag.ids[1]);
    if (!a || !b) return;
    const r = canvasRect();
    const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, drag.k0 * Math.hypot(a.x - b.x, a.y - b.y) / drag.d0));
    view.k = k;
    view.x = mid.x - drag.wx * k;
    view.y = mid.y - drag.wy * k;
    applyView();
  } else if (drag.kind === 'band') {
    const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const r = canvasRect();
    const x1 = Math.min(drag.sx, ev.clientX), y1 = Math.min(drag.sy, ev.clientY);
    const x2 = Math.max(drag.sx, ev.clientX), y2 = Math.max(drag.sy, ev.clientY);
    const m = document.getElementById('marquee');
    m.hidden = false;
    m.style.left = (x1 - r.left) + 'px';
    m.style.top = (y1 - r.top) + 'px';
    m.style.width = (x2 - x1) + 'px';
    m.style.height = (y2 - y1) + 'px';
    const w1 = worldAt(x1, y1), w2 = worldAt(x2, y2);
    sel.clear();
    for (const id of drag.base) sel.add(id);
    for (const n of flow.nodes) {
      if (n.x < w2.x && n.x + NODE_W > w1.x && n.y < w2.y && n.y + nodeHeight(n) > w1.y) sel.add(n.id);
    }
    syncSelClasses();
  } else if (drag.kind === 'nodes') {
    const dx = (ev.clientX - drag.sx) / view.k, dy = (ev.clientY - drag.sy) / view.k;
    if (!drag.active) {
      if (Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 3) return;
      drag.active = true;
      histBefore(flow, null);
    }
    for (const m of drag.moved) {
      m.n.x = Math.round(m.x0 + dx);
      m.n.y = Math.round(m.y0 + dy);
      const rec = nodeEls.get(m.n.id);
      if (rec) rec.el.style.transform = 'translate(' + m.n.x + 'px,' + m.n.y + 'px)';
    }
    layoutEdges(drag.ids);
  } else if (drag.kind === 'edge') {
    const w = worldAt(ev.clientX, ev.clientY);
    if (Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) > 4) drag.active = true;
    const over = hoveredNode(ev.clientX, ev.clientY);
    const target = over && over !== drag.from ? over : null;
    drag.target = target;
    setDropTarget(target, drag.from);
    if (target) {
      const tn = nodeById(flow, target);
      const end = toScreen(tn.x, tn.y + nodeHeight(tn) / 2);
      const ww = { x: (end.x - view.x) / view.k, y: (end.y - view.y) / view.k };
      showTempEdge(drag.from, drag.port, ww.x, ww.y);
    } else {
      showTempEdge(drag.from, drag.port, w.x, w.y);
    }
  }
}

function onPointerUp(ev) {
  if (paletteDrag) { paletteUp(ev); return; }
  if (!drag) return;
  const d = drag;
  if (d.kind === 'touch' || d.kind === 'pinch') {
    touches.delete(ev.pointerId);
    if (touches.size === 1 && d.kind === 'pinch') {
      const id = Array.from(touches.keys())[0];
      const p = touches.get(id);
      drag = { kind: 'touch', id: id, sx: p.x, sy: p.y, vx: view.x, vy: view.y, moved: true };
    } else if (touches.size === 0) {
      drag = null;
      if (d.kind === 'touch' && !d.moved) clearSelection();
    }
    return;
  }
  drag = null;
  if (d.kind === 'pan') {
    if (!d.moved && d.button === 0) clearSelection();
  } else if (d.kind === 'band') {
    document.getElementById('marquee').hidden = true;
    if (d.moved) selectionChanged();
  } else if (d.kind === 'nodes') {
    if (d.active) afterMove();
  } else if (d.kind === 'edge') {
    hideTempEdge();
    setDropTarget(null, d.from);
    const over = hoveredNode(ev.clientX, ev.clientY);
    if (over === d.from) {
      if (!d.active) selectOnly(d.from);
      return;
    }
    if (d.target) {
      const to = d.target;
      if (setEdge(d.from, d.port, to)) afterStructure();
      selectOnly(d.from);
    } else if (d.active) {
      const w = worldAt(ev.clientX, ev.clientY);
      openTargetMenu(ev.clientX, ev.clientY, d.from, d.port, w.x, w.y);
    } else {
      selectOnly(d.from);
    }
  }
}

// ---- edges changed from the canvas ----

function canAddEdge() {
  if (flow.edges.length >= MAX_EDGES) { notify(L('A flow can have at most ' + MAX_EDGES + ' edges.', '線は' + MAX_EDGES + '本までです。')); return false; }
  return true;
}

function setEdge(from, port, to) {
  const old = edgeFrom(flow, from, port);
  if (old && old.to === to) return false;
  if (!old && !canAddEdge()) return false;
  histBefore(flow, null);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === from && e.port === port); });
  flow.edges.push({ from: from, port: port, to: to });
  return true;
}

// ---- the menu that offers the six node types after an edge is dropped on empty canvas ----

function openTargetMenu(clientX, clientY, from, port, wx, wy) {
  menuState = { from: from, port: port, wx: wx, wy: wy };
  const menu = document.getElementById('node-menu');
  while (menu.firstChild) menu.removeChild(menu.firstChild);
  const node = nodeById(flow, from);
  const p = node ? portsOf(node).find(function (x) { return x.port === port; }) : null;
  const head = el('div', 'menu-title');
  const label = p ? p.label : '?';
  head.textContent = L('Create a node to connect to exit "' + label + '"', '出口「' + label + '」のつなぎ先を作る');
  menu.appendChild(head);
  if (edgeFrom(flow, from, port)) {
    const del = el('button', 'menu-item danger');
    del.type = 'button';
    del.textContent = L('Delete the edge', '線を消す');
    del.addEventListener('click', function () {
      histBefore(flow, null);
      flow.edges = flow.edges.filter(function (e) { return !(e.from === from && e.port === port); });
      closeTargetMenu();
      afterStructure();
    });
    menu.appendChild(del);
  }
  for (const t of TYPES) {
    const b = el('button', 'menu-item');
    b.type = 'button';
    b.dataset.type = t.type;
    b.appendChild(iconSvg('ic-' + t.type, 'ico'));
    const name = el('span', 'menu-name');
    name.textContent = t.name;
    b.appendChild(name);
    b.addEventListener('click', function () { createConnectedNode(t.type, from, port, wx, wy); });
    menu.appendChild(b);
  }
  menu.hidden = false;
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(vw - w - 8, clientX + 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(vh - h - 8, clientY + 8)) + 'px';
  const first = menu.querySelector('button');
  if (first) first.focus({ preventScroll: true });
}

function closeTargetMenu() {
  if (!menuState) return;
  menuState = null;
  document.getElementById('node-menu').hidden = true;
}

function menuKey(e) {
  if (!menuState) return false;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeTargetMenu();
    cvEl.focus({ preventScroll: true });
    return true;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const items = Array.from(document.querySelectorAll('#node-menu button'));
    if (!items.length) return true;
    e.preventDefault();
    let i = items.indexOf(document.activeElement);
    i = (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[i].focus();
    return true;
  }
  return false;
}

// ---- adding nodes, from the palette or from the exit menu ----

function canAddNode() {
  if (flow.nodes.length >= MAX_NODES) { notify(L('A flow can have at most ' + MAX_NODES + ' nodes.', 'ノードは' + MAX_NODES + '個までです。')); return false; }
  return true;
}

function createConnectedNode(type, from, port, wx, wy) {
  closeTargetMenu();
  if (!canAddNode()) return;
  if (!edgeFrom(flow, from, port) && !canAddEdge()) return;
  histBefore(flow, null);
  const n = newNode(type, 0, 0, flow.nodes);
  n.x = Math.round(wx + 6);
  n.y = Math.round(wy - nodeHeight(n) / 2);
  flow.nodes.push(n);
  flow.edges = flow.edges.filter(function (e) { return !(e.from === from && e.port === port); });
  flow.edges.push({ from: from, port: port, to: n.id });
  if (!flow.start) flow.start = n.id;
  afterStructure();
  selectOnly(n.id);
}

function addNodeAt(type, wx, wy) {
  if (readOnly) return;
  if (!canAddNode()) return;
  histBefore(flow, null);
  const n = newNode(type, 0, 0, flow.nodes);
  n.x = Math.round(wx - NODE_W / 2);
  n.y = Math.round(wy - nodeHeight(n) / 2);
  flow.nodes.push(n);
  if (!flow.start) flow.start = n.id;
  afterStructure();
  selectOnly(n.id);
}

// A palette click puts the node near the middle of the view, on the first spot that does not
// overlap an existing card, so repeated clicks never stack cards on top of each other.
function addAtViewCenter(type) {
  if (readOnly) return;
  if (!canAddNode()) return;
  const r = canvasRect();
  const cx = (r.width / 2 - view.x) / view.k;
  const cy = (r.height / 2 - view.y) / view.k;
  histBefore(flow, null);
  const n = newNode(type, 0, 0, flow.nodes);
  const h = nodeHeight(n);
  const gap = 16, stepX = NODE_W + 32, stepY = 164;
  const spots = [[-NODE_W / 2, -h / 2]];
  for (let ring = 1; ring <= 6; ring++) {
    for (let j = -ring; j <= ring; j++) {
      for (let i = -ring; i <= ring; i++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        spots.push([i * stepX - NODE_W / 2, j * stepY - h / 2]);
      }
    }
  }
  let best = null;
  for (const s of spots) {
    const x = Math.round(cx + s[0]), y = Math.round(cy + s[1]);
    let hits = 0;
    for (const m of flow.nodes) {
      if (x < m.x + NODE_W + gap && x + NODE_W + gap > m.x && y < m.y + nodeHeight(m) + gap && y + h + gap > m.y) hits += 1;
    }
    if (!best || hits < best.hits) best = { x: x, y: y, hits: hits };
    if (hits === 0) break;
  }
  n.x = best.x;
  n.y = best.y;
  flow.nodes.push(n);
  if (!flow.start) flow.start = n.id;
  afterStructure();
  selectOnly(n.id);
}

// ---- dragging from the palette ----

function startPaletteDrag(ev, type) {
  if (readOnly || ev.button !== 0) return;
  paletteDrag = { type: type, sx: ev.clientX, sy: ev.clientY, active: false };
}

function paletteMove(ev) {
  const p = paletteDrag;
  if (!p.active) {
    if (Math.hypot(ev.clientX - p.sx, ev.clientY - p.sy) < 5) return;
    p.active = true;
    const gh = document.getElementById('drag-ghost');
    while (gh.firstChild) gh.removeChild(gh.firstChild);
    gh.appendChild(iconSvg('ic-' + p.type, 'ico'));
    const s = document.createElement('span');
    s.textContent = TYPE_MAP[p.type].name;
    gh.appendChild(s);
    gh.hidden = false;
  }
  const gh = document.getElementById('drag-ghost');
  gh.style.left = (ev.clientX + 12) + 'px';
  gh.style.top = (ev.clientY + 10) + 'px';
}

function paletteUp(ev) {
  const p = paletteDrag;
  paletteDrag = null;
  const gh = document.getElementById('drag-ghost');
  gh.hidden = true;
  if (!p.active) return;
  suppressPaletteClick = true;
  setTimeout(function () { suppressPaletteClick = false; }, 0);
  const r = canvasRect();
  if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
    const w = worldAt(ev.clientX, ev.clientY);
    addNodeAt(p.type, w.x, w.y);
  }
}
