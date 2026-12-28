// Node geometry and the SVG edges between exits and nodes. Edges live in screen space behind
// the cards. A smooth curve is used when it touches no other card; otherwise the edge travels
// along a clear lane above or below the cards in its way. Routes are cached in flow coordinates,
// so panning and zooming only re-project them, and a drag rewrites only the edges it touches.

const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_W = 240;
const NODE_BASE = 74;   // header + preview + borders
const NODE_ROW = 26;    // one exit row
const NODE_FIRST = 84;  // centre of the first exit row from the node's top
const STUB = 24;
const LANE_PAD = 28;

const edgeEls = new Map();
const edgeRoutes = new Map();

function edgeKey(from, port) { return from + '\u0001' + port; }
function nodeHeight(n) { return NODE_BASE + NODE_ROW * portsOf(n).length; }
function r2(v) { return Math.round(v * 100) / 100; }

function exitIndex(n, port) {
  const ps = portsOf(n);
  for (let i = 0; i < ps.length; i++) if (ps[i].port === port) return i;
  return -1;
}

function exitWorld(n, port) {
  const i = exitIndex(n, port);
  if (i < 0) return null;
  return { x: n.x + NODE_W, y: n.y + NODE_FIRST + i * NODE_ROW };
}

function toScreen(wx, wy) {
  return { x: view.x + wx * view.k, y: view.y + wy * view.k };
}

// The node an exit really leads to, or null when the edge is missing or points nowhere.
function edgeTarget(f, nodeId, port) {
  const e = edgeFrom(f, nodeId, port);
  if (!e) return null;
  return nodeById(f, e.to);
}

function bend(fx, tx) {
  return Math.max(26, Math.min(220, Math.abs(tx - fx) * 0.45));
}

function curveD(fx, fy, tx, ty) {
  const c = bend(fx, tx);
  return 'M' + r2(fx) + ' ' + r2(fy) + ' C' + r2(fx + c) + ' ' + r2(fy) + ' ' + r2(tx - c) + ' ' + r2(ty) + ' ' + r2(tx) + ' ' + r2(ty);
}

// Rounded polyline through points: used for edges that travel along a lane.
function roundedPath(pts, r) {
  let d = 'M' + r2(pts[0].x) + ' ' + r2(pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const abx = b.x - a.x, aby = b.y - a.y, bcx = c.x - b.x, bcy = c.y - b.y;
    const lab = Math.hypot(abx, aby) || 1, lbc = Math.hypot(bcx, bcy) || 1;
    const rr = Math.min(r, lab / 2, lbc / 2);
    const p1 = { x: b.x - abx / lab * rr, y: b.y - aby / lab * rr };
    const p2 = { x: b.x + bcx / lbc * rr, y: b.y + bcy / lbc * rr };
    d += ' L' + r2(p1.x) + ' ' + r2(p1.y) + ' Q' + r2(b.x) + ' ' + r2(b.y) + ' ' + r2(p2.x) + ' ' + r2(p2.y);
  }
  const last = pts[pts.length - 1];
  return d + ' L' + r2(last.x) + ' ' + r2(last.y);
}

function worldCards() {
  return flow.nodes.map(function (n) { return { id: n.id, l: n.x, t: n.y, r: n.x + NODE_W, b: n.y + nodeHeight(n) }; });
}

function cubicClean(s, t, cards, skipA, skipB) {
  const c = bend(s.x, t.x);
  for (let i = 1; i < 48; i++) {
    const u = i / 48, v = 1 - u;
    const px = v * v * v * s.x + 3 * v * v * u * (s.x + c) + 3 * v * u * u * (t.x - c) + u * u * u * t.x;
    const py = v * v * v * s.y + 3 * v * v * u * s.y + 3 * v * u * u * t.y + u * u * u * t.y;
    for (const cd of cards) {
      if (cd.id === skipA || cd.id === skipB) continue;
      if (px > cd.l + 1.5 && px < cd.r - 1.5 && py > cd.t + 1.5 && py < cd.b - 1.5) return false;
    }
  }
  return true;
}

function segHits(a, b, cards, skipA, skipB) {
  if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5) return 0;
  let hits = 0;
  const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
  for (const c of cards) {
    if (c.id === skipA || c.id === skipB) continue;
    const l = c.l - 2, r = c.r + 2, t = c.t - 2, btm = c.b + 2;
    if (x1 === x2) { if (x1 > l && x1 < r && y2 > t && y1 < btm) hits += 1; }
    else if (y1 === y2) { if (y1 > t && y1 < btm && x2 > l && x1 < r) hits += 1; }
  }
  return hits;
}

function orthCandidate(s, t, cards, skipA, skipB, lane) {
  const stubS = STUB;
  let stubT = STUB;
  if (Math.abs((t.x - stubT) - (s.x + stubS)) < 6 && t.x - stubT > s.x) stubT = 14;
  const raw = [
    { x: s.x, y: s.y }, { x: s.x + stubS, y: s.y }, { x: s.x + stubS, y: lane },
    { x: t.x - stubT, y: lane }, { x: t.x - stubT, y: t.y }, { x: t.x, y: t.y },
  ];
  const pts = [];
  for (const p of raw) {
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last.x - p.x) + Math.abs(last.y - p.y) > 0.5) pts.push({ x: p.x, y: p.y });
  }
  let hits = 0, len = 0;
  for (let i = 1; i < pts.length; i++) {
    hits += segHits(pts[i - 1], pts[i], cards, skipA, skipB);
    len += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
  }
  return { kind: 'poly', pts: pts, hits: hits, len: len };
}

function orthRoute(s, t, cards, skipA, skipB) {
  const x1 = Math.min(s.x, t.x), x2 = Math.max(s.x, t.x);
  let top = Infinity, bottom = -Infinity;
  for (const c of cards) {
    if (c.r > x1 - 20 && c.l < x2 + 20) { top = Math.min(top, c.t); bottom = Math.max(bottom, c.b); }
  }
  if (!isFinite(top)) { top = Math.min(s.y, t.y); bottom = Math.max(s.y, t.y); }
  const a = orthCandidate(s, t, cards, skipA, skipB, top - LANE_PAD);
  const b = orthCandidate(s, t, cards, skipA, skipB, bottom + LANE_PAD);
  if (a.hits !== b.hits) return a.hits < b.hits ? a : b;
  if (a.hits === 0) return Math.abs(s.y - (top - LANE_PAD)) <= Math.abs(s.y - (bottom + LANE_PAD)) ? a : b;
  return a.len <= b.len ? a : b;
}

// Flow-space route for one edge, cached by the geometry it depends on.
function edgeRoute(e) {
  const key = edgeKey(e.from, e.port);
  const from = nodeById(flow, e.from);
  const to = nodeById(flow, e.to);
  if (!from || !to) { edgeRoutes.delete(key); return null; }
  const idx = exitIndex(from, e.port);
  if (idx < 0) { edgeRoutes.delete(key); return null; }
  const s = { x: from.x + NODE_W, y: from.y + NODE_FIRST + idx * NODE_ROW };
  const t = { x: to.x, y: to.y + nodeHeight(to) / 2 };
  const sig = [s.x, s.y, t.x, t.y, nodeHeight(from), nodeHeight(to)].join(',');
  const cached = edgeRoutes.get(key);
  if (cached && cached.sig === sig) return cached.route;
  const cards = worldCards();
  let route;
  if (t.x >= s.x - 4 && cubicClean(s, t, cards, from.id, to.id)) route = { kind: 'cubic', s: s, t: t };
  else {
    route = orthRoute(s, t, cards, from.id, to.id);
    if (route.pts.length < 2) route = { kind: 'cubic', s: s, t: t };
  }
  edgeRoutes.set(key, { sig: sig, route: route });
  return route;
}

function routeToD(route) {
  if (route.kind === 'cubic') {
    const a = toScreen(route.s.x, route.s.y), b = toScreen(route.t.x, route.t.y);
    return curveD(a.x, a.y, b.x, b.y);
  }
  return roundedPath(route.pts.map(function (p) { return toScreen(p.x, p.y); }), 13);
}

function applyEdgeSelection() {
  for (const [key, el] of edgeEls) {
    if (key === selEdge) el.g.classList.add('sel'); else el.g.classList.remove('sel');
  }
}

// Rebuild all edge elements after a structural change (add, delete, replace, undo, load).
function renderEdges() {
  const layer = document.getElementById('edge-layer');
  while (layer.firstChild) layer.removeChild(layer.firstChild);
  edgeEls.clear();
  edgeRoutes.clear();
  for (const e of flow.edges) {
    const key = edgeKey(e.from, e.port);
    if (edgeEls.has(key)) continue;
    const route = edgeRoute(e);
    if (!route) continue;
    const d = routeToD(route);
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'edge');
    g.dataset.key = key;
    const hit = document.createElementNS(SVG_NS, 'path');
    hit.setAttribute('class', 'edge-hit');
    hit.setAttribute('d', d);
    const line = document.createElementNS(SVG_NS, 'path');
    line.setAttribute('class', 'edge-line');
    line.setAttribute('d', d);
    g.appendChild(hit);
    g.appendChild(line);
    hit.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      selectEdge(key);
    });
    layer.appendChild(g);
    edgeEls.set(key, { g: g, hit: hit, line: line, edge: e });
  }
  applyEdgeSelection();
}

// Rewrite paths. With ids, only edges touching those nodes (routes recomputed). With null, every
// edge is re-projected for a new view, which is just arithmetic on the cached route.
function layoutEdges(ids) {
  for (const el of edgeEls.values()) {
    if (ids && !ids.has(el.edge.from) && !ids.has(el.edge.to)) continue;
    const route = edgeRoute(el.edge);
    if (!route) continue;
    const d = routeToD(route);
    el.line.setAttribute('d', d);
    el.hit.setAttribute('d', d);
  }
}

// ---- the temporary edge shown while dragging from an exit ----

function tempEdgeEl() { return document.getElementById('temp-edge'); }

function showTempEdge(fromId, port, wx, wy) {
  const el = tempEdgeEl();
  const from = nodeById(flow, fromId);
  const p = from && exitWorld(from, port);
  if (!p) { el.setAttribute('hidden', ''); return; }
  const s = toScreen(p.x, p.y);
  const t = toScreen(wx, wy);
  let d;
  if (t.x >= s.x - 4) d = curveD(s.x, s.y, Math.max(t.x, s.x + 8), t.y);
  else {
    const stub = 30;
    const lane = t.y > s.y ? Math.max(s.y, t.y) + 24 : Math.min(s.y, t.y) - 24;
    d = roundedPath([
      { x: s.x, y: s.y }, { x: s.x + stub, y: s.y }, { x: s.x + stub, y: lane },
      { x: t.x - stub, y: lane }, { x: t.x - stub, y: t.y }, { x: t.x, y: t.y },
    ], 12);
  }
  el.setAttribute('d', d);
  el.removeAttribute('hidden');
}

function hideTempEdge() {
  const el = tempEdgeEl();
  if (el) el.setAttribute('hidden', '');
}
