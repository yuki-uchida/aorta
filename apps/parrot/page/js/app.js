const ERROR_TEXT = {
  denied: L('Microphone access was denied', 'マイクの使用が拒否されました'),
  mic: L("Can't use the microphone", 'マイクを使えません'),
  server: L("Can't reach the server", 'サーバーにつながりません'),
  answer: L("Can't read the server's answer", 'サーバーの返事を読めません'),
  timeout: L('Could not connect', '接続できませんでした'),
  audio: L("Can't start audio", '音声を開始できません'),
  unsupported: L("This browser can't use it", 'このブラウザでは使えません'),
};
const SERVER_LOST_TEXT = L('The server disconnected', 'サーバーが切れました');
let current = null;
window.current = null;
let rafId = 0;

function makeToken() {
  return {
    cancelled: false, phase: 'connecting', micStream: null, ws: null, pc: null, ctxs: [],
    timers: new Set(), aborters: new Set(), micAnalyser: null, parrotAnalyser: null,
    micMeter: null, parrotMeter: null, parrotMeterAnalyser: null, remoteCtx: null, remoteAnalyser: null,
  };
}

function cleanupToken(token) {
  token.cancelled = true;
  if (token.ws) {
    token.ws.onopen = token.ws.onmessage = token.ws.onerror = token.ws.onclose = null;
    try { token.ws.close(); } catch (_) {}
    token.ws = null;
  }
  if (token.pc) {
    token.pc.onconnectionstatechange = null;
    token.pc.ontrack = null;
    try { token.pc.close(); } catch (_) {}
    token.pc = null;
  }
  for (const abort of Array.from(token.aborters)) {
    try { abort(); } catch (_) {}
  }
  token.aborters.clear();
  for (const timer of token.timers) clearTimeout(timer);
  token.timers.clear();
  stopStream(token.micStream);
  token.micStream = null;
  for (const ctx of token.ctxs) closeAudioContext(ctx);
  token.ctxs = [];
  el.audio.pause();
  el.audio.srcObject = null;
  token.micAnalyser = token.parrotAnalyser = token.micMeter = token.parrotMeter = null;
  token.parrotMeterAnalyser = token.remoteCtx = token.remoteAnalyser = null;
}

function showIdle(text, tone) {
  setButton(L('Talk', '話す'));
  setModesDisabled(false);
  setState(text, tone);
  renderMeters(null, null);
}

function failToken(token, message) {
  if (!token || token !== current) return;
  cleanupToken(token);
  current = null;
  window.current = null;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  showIdle(message, 'error');
}

function onReady(token) {
  if (token !== current || token.cancelled) { cleanupToken(token); return; }
  token.phase = 'active';
  setButton(L('Stop', 'やめる'));
  setModesDisabled(true);
  setState(L('Listening', '聞いています'), '');
  if (token.interrupt) token.interrupt.reset();
  if (!rafId) rafId = requestAnimationFrame(tick);
}

function tick(now) {
  rafId = 0;
  const token = current;
  if (!token || token.phase !== 'active' || token.cancelled) return;
  if (token.micAnalyser && !token.micMeter) token.micMeter = new LevelMeter(token.micAnalyser);
  if (token.parrotAnalyser && token.parrotAnalyser !== token.parrotMeterAnalyser) {
    token.parrotMeter = new LevelMeter(token.parrotAnalyser);
    token.parrotMeterAnalyser = token.parrotAnalyser;
  }
  const micRms = token.micMeter ? token.micMeter.read() : 0;
  const parrotRms = token.parrotMeter ? token.parrotMeter.read() : 0;
  const audible = token.interrupt.update(now, micRms, parrotRms);
  renderMeters(token.micMeter, token.parrotMeter);
  setState(L(audible ? 'The parrot is speaking' : 'Listening', audible ? 'オウムが話しています' : '聞いています'), '');
  rafId = requestAnimationFrame(tick);
}

function stopCurrent() {
  const token = current;
  if (!token) return;
  cleanupToken(token);
  current = null;
  window.current = null;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  showIdle(L('Stopped', '停止しました'), '');
}

async function startCurrent() {
  if (current) return;
  const token = makeToken();
  token.interrupt = new InterruptionMeter(showInterrupt);
  current = token;
  window.current = token;
  showInterrupt(null);
  renderMeters(null, null);
  setButton(L('Stop', 'やめる'));
  setModesDisabled(true);
  setState(L('Connecting…', '接続しています…'), '');
  const hooks = {
    ready: () => onReady(token),
    fail: (reason) => {
      if (token !== current || token.cancelled) return;
      const message = reason === 'server'
        ? (token.phase === 'active' ? SERVER_LOST_TEXT : ERROR_TEXT.server)
        : (ERROR_TEXT[reason] || L('An error occurred', 'エラーが起きました'));
      failToken(token, message);
    },
  };
  try {
    if (selectedMode() === 'websocket') await connectWebSocket(token, hooks);
    else await connectWebRtc(token, hooks);
  } catch (err) {
    if (token.cancelled || token !== current || err === CANCELLED) return;
    const reason = err instanceof SessionError ? err.reason : 'unknown';
    failToken(token, ERROR_TEXT[reason] || L('Could not connect', '接続できませんでした'));
  }
}

el.talk.addEventListener('click', () => {
  if (current) stopCurrent();
  else startCurrent();
});
window.addEventListener('pagehide', stopCurrent);
showInterrupt(null);
showIdle(L('Stopped', '停止しています'), '');
