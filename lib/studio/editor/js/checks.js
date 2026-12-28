// Problems the page can see without a server, and how server problems are merged with them.
// Problem shape matches the server: { node, field, port, text, severity: 'error' | 'warning' }.
// Rules follow flow.problems so the page never blocks a run the server would allow.

function prob(node, field, port, text, severity) {
  return { node: node || '', field: field || '', port: port || '', text: text, severity: severity || 'error' };
}

function isOpenPort(port) { return port === 'silence' || port === 'failed'; }

function validName(s) {
  return /^[A-Za-z0-9_\-\p{L}\p{N}]{1,64}$/u.test(s);
}

// Same text format the server's number parser accepts: optional sign, ASCII digits, optional
// fraction and exponent, finite after trimming.
function isNumberText(v) {
  const s = String(v).trim();
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) && isFinite(Number(s));
}

function hasControl(s) { return /[\x00-\x1f\x7f]/.test(String(s)); }

function urlHostHasPlaceholder(url) {
  const a = url.indexOf('://');
  if (a < 0) return false;
  const rest = url.slice(a + 3);
  const m = /[/?#]/.exec(rest);
  const host = m ? rest.slice(0, m.index) : rest;
  return host.indexOf('{{') >= 0;
}

function validJson(text) {
  if (!text) return true;
  try { JSON.parse(text); return true; } catch (e) { return false; }
}

function validSavePath(path) {
  if (!path) return true;
  const parts = String(path).split('.');
  if (parts.length > 64) return false;
  for (const p of parts) if (!p) return false;
  return true;
}

function checkTextLen(out, nodeId, field, port, value, what) {
  if (charCount(String(value)) > MAX_TEXT) {
    out.push(prob(nodeId, field, port, what + 'が8000文字を超えています。'));
  }
}

function nameProblem(out, n, field, port, name, what, emptyText) {
  if (!name) out.push(prob(n.id, field, port, emptyText));
  else if (!validName(name)) out.push(prob(n.id, field, port, what + '「' + name + '」は1〜64文字の英数字・日本語・_・-で書いてください。'));
}

function scanTemplate(text, nodeId, field, port, assigned, reported, out) {
  const s = String(text || '');
  let i = 0;
  while (i + 1 < s.length) {
    if (s[i] === '{' && s[i + 1] === '{') {
      let j = i + 2;
      let closed = false;
      while (j + 1 < s.length) {
        if (s[j] === '}' && s[j + 1] === '}') { closed = true; break; }
        j += 1;
      }
      if (!closed) {
        out.push(prob(nodeId, field, port, '{{ を閉じる }} がありません。'));
        return;
      }
      const name = s.slice(i + 2, j);
      if (!validName(name)) {
        out.push(prob(nodeId, field, port, '変数{{' + name + '}}の名前が正しくありません。'));
      } else if (!assigned.has(name) && !reported.has(name)) {
        reported.add(name);
        out.push(prob(nodeId, field, port, '変数「' + name + '」はどこでも代入されません。'));
      }
      i = j + 2;
    } else {
      i += 1;
    }
  }
}

function isBlockingType(type) {
  return type === 'listen' || type === 'model' || type === 'call';
}

function checkCycles(f, adj, out) {
  const color = new Array(f.nodes.length).fill(0);
  const reported = new Set();
  for (let s = 0; s < f.nodes.length; s += 1) {
    if (isBlockingType(f.nodes[s].type) || color[s] !== 0) continue;
    color[s] = 1;
    const stack = [[s, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const v = top[0];
      const next = top[1];
      if (next < adj[v].length) {
        top[1] = next + 1;
        const w = adj[v][next];
        if (isBlockingType(f.nodes[w].type)) continue;
        if (color[w] === 1) {
          const id = f.nodes[v].id;
          if (!reported.has(id)) {
            reported.add(id);
            out.push(prob(id, '', '', 'listenもmodelもcallも通らない輪があります。'));
          }
        } else if (color[w] === 0) {
          color[w] = 1;
          stack.push([w, 0]);
        }
      } else {
        color[v] = 2;
        stack.pop();
      }
    }
  }
}

function localProblems(f) {
  const out = [];
  checkTextLen(out, '', 'name', '', f.name, '流れの名前');
  if (f.nodes.length > MAX_NODES) out.push(prob('', 'nodes', '', 'ノードは500個までです（今は' + f.nodes.length + '個）。'));
  if (f.edges.length > MAX_EDGES) out.push(prob('', 'edges', '', '線は2000本までです（今は' + f.edges.length + '本）。'));

  const idToIndex = new Map();
  for (let i = 0; i < f.nodes.length; i += 1) {
    const n = f.nodes[i];
    if (!n.id) out.push(prob('', 'id', '', 'ノードにIDがありません。'));
    else if (idToIndex.has(n.id)) out.push(prob(n.id, 'id', '', 'ノードのID「' + n.id + '」が重なっています。'));
    else idToIndex.set(n.id, i);
  }
  if (!f.start) out.push(prob('', 'start', '', '開始ノードが決まっていません。'));
  else if (!idToIndex.has(f.start)) out.push(prob('', 'start', '', '開始ノードが見つかりません。選び直してください。'));

  const inputNames = new Set();
  const assigned = new Set();
  for (const x of f.inputs) {
    const name = x.name;
    if (!name) out.push(prob('', 'inputs', '', '入力の名前が空です。'));
    else if (!validName(name)) out.push(prob('', 'inputs', '', '入力の名前「' + name + '」は1〜64文字の英数字・日本語・_・-で書いてください。'));
    else if (inputNames.has(name)) out.push(prob('', 'inputs', '', '入力「' + name + '」が重なっています。'));
    else inputNames.add(name);
    if (name) assigned.add(name);
    checkTextLen(out, '', 'inputs', '', x.example, '入力の例');
  }

  for (const n of f.nodes) {
    checkTextLen(out, n.id, 'title', '', n.title, 'ノードの見出し');
    if (n.type === 'say') {
      if (!n.text) out.push(prob(n.id, 'text', '', '話す文が空です。'));
      checkTextLen(out, n.id, 'text', '', n.text, '話す文');
    } else if (n.type === 'end') {
      checkTextLen(out, n.id, 'text', '', n.text, '終わりの文');
    } else if (n.type === 'listen') {
      nameProblem(out, n, 'variable', '', n.variable, '変数名', '聞いた言葉を入れる変数が空です。');
      if (n.variable) assigned.add(n.variable);
      if (n.silence_ms === 0) out.push(prob(n.id, 'silence_ms', '', '待つ時間が0です。'));
    } else if (n.type === 'model') {
      if (!n.instructions) out.push(prob(n.id, 'instructions', '', 'AIへの指示が空です。'));
      checkTextLen(out, n.id, 'instructions', '', n.instructions, 'AIへの指示');
      if (n.silence_ms === 0) out.push(prob(n.id, 'silence_ms', '', '待つ時間が0です。'));
      if (n.max_turns === 0) out.push(prob(n.id, 'max_turns', '', 'やりとりの回数が0回です。'));
      if (n.exits.length > MAX_LIST) out.push(prob(n.id, 'exits', '', '出口は100個までです。'));
      const ports = new Set(['silence', 'failed']);
      for (const ex of n.exits) {
        const ep = ex.port;
        if (!ep) out.push(prob(n.id, 'exits', '', '出口の名前が空です。'));
        else if (!validName(ep)) out.push(prob(n.id, 'exits', ep, '出口の名前「' + ep + '」は1〜64文字の英数字・日本語・_・-で書いてください。'));
        else if (ep === 'silence' || ep === 'failed') out.push(prob(n.id, 'exits', ep, '出口「' + ep + '」はモデルが最初から使う名前なので付けられません。'));
        else if (ports.has(ep)) out.push(prob(n.id, 'exits', ep, '出口「' + ep + '」が重なっています。'));
        else ports.add(ep);
        checkTextLen(out, n.id, 'label', ep, ex.label, '出口の見出し');
        checkTextLen(out, n.id, 'description', ep, ex.description, '出口の説明');
        if (ex.variables.length > MAX_LIST) out.push(prob(n.id, 'variables', ep, '出口の変数は100個までです。'));
        const seen = new Set();
        for (const v of ex.variables) {
          const name = v.name;
          if (!name) out.push(prob(n.id, 'variables', ep, 'モデルが埋める変数の名前が空です。'));
          else if (name === 'exit') out.push(prob(n.id, 'variables', ep, '変数名「exit」は出口を選ぶために使うので付けられません。'));
          else if (!validName(name)) out.push(prob(n.id, 'variables', ep, '変数名「' + name + '」は1〜64文字の英数字・日本語・_・-で書いてください。'));
          else if (seen.has(name)) out.push(prob(n.id, 'variables', ep, '変数「' + name + '」がこの出口に2回あります。'));
          if (name) { seen.add(name); assigned.add(name); }
          checkTextLen(out, n.id, 'variables', ep, v.description, '変数の説明');
        }
      }
    } else if (n.type === 'branch') {
      if (n.cases.length > MAX_LIST) out.push(prob(n.id, 'cases', '', '条件は100個までです。'));
      const ports = new Set(['else']);
      for (const c of n.cases) {
        const cp = c.port;
        nameProblem(out, n, 'cases', cp, cp, '出口の名前', '条件の出口の名前が空です。');
        if (cp === 'else') out.push(prob(n.id, 'cases', cp, '出口「else」は条件に合わなかったときに使う名前なので付けられません。'));
        else if (cp && ports.has(cp)) out.push(prob(n.id, 'cases', cp, '出口「' + cp + '」が重なっています。'));
        else if (cp) ports.add(cp);
        checkTextLen(out, n.id, 'label', cp, c.label, '条件の見出し');
        if (!TEST_MAP[c.test]) {
          out.push(prob(n.id, 'test', cp, '知らない比べ方「' + c.test + '」です。'));
        }
        const visit = c.test === 'visits';
        if (!visit || c.variable) nameProblem(out, n, 'variable', cp, c.variable, '変数名', '比べる変数が空です。');
        const v0 = c.values.length ? c.values[0] : '';
        if (visit || c.test === 'less' || c.test === 'greater') {
          if (!c.values.length) out.push(prob(n.id, 'values', cp, visit ? '何回目かの数がありません。' : '比べる値がありません。'));
          else if (!isNumberText(v0)) out.push(prob(n.id, 'values', cp, visit ? '何回目の値「' + v0 + '」が数ではありません。' : '比べる値「' + v0 + '」が数ではないので大小を比べられません。'));
        } else if (c.test !== 'exists' && TEST_MAP[c.test]) {
          if (!c.values.length) out.push(prob(n.id, 'values', cp, '比べる値がありません。'));
        }
        if (c.values.length > MAX_LIST) out.push(prob(n.id, 'values', cp, '条件の値は100個までです。'));
        for (const val of c.values) checkTextLen(out, n.id, 'values', cp, val, '条件の値');
      }
    } else if (n.type === 'call') {
      if (!n.method) out.push(prob(n.id, 'method', '', '呼び出し方（GETやPOST）が空です。'));
      else if (!VALID_METHODS[n.method]) out.push(prob(n.id, 'method', '', '呼び出し方「' + n.method + '」はGET・POST・PUT・PATCH・DELETEのどれかにしてください。'));
      checkTextLen(out, n.id, 'method', '', n.method, '呼び出し方');
      if (!n.url) out.push(prob(n.id, 'url', '', '呼び出す先のURLが空です。'));
      else {
        checkTextLen(out, n.id, 'url', '', n.url, 'URL');
        if (hasControl(n.url)) out.push(prob(n.id, 'url', '', 'URLに改行や制御文字が入っています。'));
        else if (!/^https?:\/\//.test(n.url)) out.push(prob(n.id, 'url', '', 'URLはhttp://またはhttps://で始めてください。'));
        else if (urlHostHasPlaceholder(n.url)) out.push(prob(n.id, 'url', '', 'URLの宛先部分に{{...}}は書けません。'));
      }
      if (n.headers.length > MAX_LIST) out.push(prob(n.id, 'headers', '', 'ヘッダーは100個までです。'));
      for (const h of n.headers) {
        if (!h.name) out.push(prob(n.id, 'headers', '', 'ヘッダーの名前が空です。'));
        checkTextLen(out, n.id, 'headers', '', h.name, 'ヘッダーの名前');
        if (hasControl(h.name) || hasControl(h.value)) out.push(prob(n.id, 'headers', '', 'ヘッダーに改行や制御文字が入っています。'));
        checkTextLen(out, n.id, 'headers', '', h.value, 'ヘッダーの値');
      }
      checkTextLen(out, n.id, 'body', '', n.body, '本文');
      if (!validJson(n.body)) out.push(prob(n.id, 'body', '', '本文がJSONとして読めません。'));
      if (n.timeout_ms === 0) out.push(prob(n.id, 'timeout_ms', '', '待ち時間が0です。'));
      if (n.save.length > MAX_LIST) out.push(prob(n.id, 'save', '', '保存先は100個までです。'));
      for (const s of n.save) {
        nameProblem(out, n, 'save', '', s.variable, '変数名', '応答を入れる変数が空です。');
        if (s.variable) assigned.add(s.variable);
        checkTextLen(out, n.id, 'save', '', s.path, '応答の取り出し位置');
        if (!validSavePath(s.path)) out.push(prob(n.id, 'save', '', '応答の取り出し位置「' + s.path + '」が正しくありません。'));
      }
    }
  }

  const adj = f.nodes.map(function () { return []; });
  const rev = f.nodes.map(function () { return []; });
  const seen = new Set();
  let missingSource = false;
  for (const e of f.edges) {
    if (e.port && !validName(e.port)) {
      out.push(prob(e.from, 'port', e.port, '出口の名前「' + e.port + '」は1〜64文字の英数字・日本語・_・-で書いてください。'));
    }
    const fi = idToIndex.get(e.from);
    const ti = idToIndex.get(e.to);
    const key = e.from + '\u0000' + e.port;
    if (seen.has(key)) out.push(prob(e.from, 'edges', e.port, '同じ出口から線が2本出ています。1本にしてください。'));
    seen.add(key);
    if (fi === undefined) { missingSource = true; continue; }
    const from = f.nodes[fi];
    const port = portsOf(from).find(function (p) { return p.port === e.port; });
    if (!port) out.push(prob(e.from, 'port', e.port, 'ない出口から線が出ています。'));
    if (ti === undefined) {
      const label = port ? '出口「' + port.label + '」' : '出口';
      out.push(prob(e.from, 'to', e.port, label + 'の線の行き先がありません。つなぎ直してください。'));
    } else {
      adj[fi].push(ti);
      rev[ti].push(fi);
    }
  }
  if (missingSource) out.push(prob('', 'from', '', '存在しないノードから出ている線があります。読み込み直してください。'));

  for (const n of f.nodes) {
    const ports = portsOf(n);
    for (const p of ports) {
      if (!p.port) continue;
      if (!seen.has(n.id + '\u0000' + p.port)) {
        out.push(prob(n.id, '', p.port, '出口「' + p.label + '」に線がつながっていません。', isOpenPort(p.port) ? 'warning' : 'error'));
      }
    }
    const reported = new Set();
    if (n.type === 'say' || n.type === 'end') scanTemplate(n.text, n.id, 'text', '', assigned, reported, out);
    else if (n.type === 'model') scanTemplate(n.instructions, n.id, 'instructions', '', assigned, reported, out);
    else if (n.type === 'call') {
      scanTemplate(n.url, n.id, 'url', '', assigned, reported, out);
      scanTemplate(n.body, n.id, 'body', '', assigned, reported, out);
      for (const h of n.headers) scanTemplate(h.value, n.id, 'headers', '', assigned, reported, out);
    }
  }

  // Nodes the start cannot reach.
  if (f.start && idToIndex.has(f.start)) {
    const startIdx = idToIndex.get(f.start);
    const reach = new Array(f.nodes.length).fill(false);
    reach[startIdx] = true;
    const queue = [startIdx];
    for (let head = 0; head < queue.length; head += 1) {
      for (const next of adj[queue[head]]) {
        if (!reach[next]) { reach[next] = true; queue.push(next); }
      }
    }
    for (let i = 0; i < f.nodes.length; i += 1) {
      if (!reach[i]) out.push(prob(f.nodes[i].id, '', '', '開始からたどり着けません。', 'warning'));
    }
  }

  // Nodes that cannot reach any end node.
  const reachesEnd = new Array(f.nodes.length).fill(false);
  const endQueue = [];
  for (let i = 0; i < f.nodes.length; i += 1) {
    if (f.nodes[i].type === 'end') { reachesEnd[i] = true; endQueue.push(i); }
  }
  for (let head = 0; head < endQueue.length; head += 1) {
    for (const prev of rev[endQueue[head]]) {
      if (!reachesEnd[prev]) { reachesEnd[prev] = true; endQueue.push(prev); }
    }
  }
  for (let i = 0; i < f.nodes.length; i += 1) {
    if (!reachesEnd[i]) out.push(prob(f.nodes[i].id, '', '', 'どこを通っても終わりに着きません。', 'warning'));
  }

  checkCycles(f, adj, out);
  return out;
}

function cleanProblem(p) {
  if (!isObj(p)) return null;
  return {
    node: str(p.node), field: str(p.field), port: str(p.port),
    text: str(p.text, '問題が見つかりました。'),
    severity: p.severity === 'warning' ? 'warning' : 'error',
  };
}

function serverCovers(local, server) {
  for (const s of server) {
    if (s.node !== local.node) continue;
    if (local.severity === 'error' && s.severity !== 'error') continue;
    if (local.port && s.port === local.port) return true;
    if (local.field && s.field === local.field && (!s.port || !local.port)) return true;
    if (!local.port && !local.field && s.severity === local.severity) return true;
  }
  return false;
}

// Server problems are authoritative; local ones fill in what the server did not mention.
function mergeProblems(local, server) {
  const out = server.slice();
  for (const p of local) if (!serverCovers(p, server)) out.push(p);
  return out;
}

function countProblems(problems) {
  let errors = 0, warnings = 0;
  for (const p of problems) { if (p.severity === 'warning') warnings += 1; else errors += 1; }
  return { errors: errors, warnings: warnings, total: problems.length };
}

function problemsForNode(problems, id) {
  return problems.filter(function (p) { return p.node === id; });
}

function worstSeverity(list) {
  let rank = 0;
  for (const p of list) rank = Math.max(rank, p.severity === 'warning' ? 1 : 2);
  return rank === 2 ? 'error' : (rank === 1 ? 'warning' : '');
}
