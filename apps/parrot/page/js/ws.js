function talkSocketUrl() {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/talk`;
}

function waitForSocketOpen(token, ws) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      token.timers.delete(timer);
      token.aborters.delete(abort);
      ws.onopen = ws.onerror = ws.onclose = null;
      if (err) reject(err);
      else resolve();
    };
    const abort = () => finish(CANCELLED);
    const timer = setTimeout(() => finish(new SessionError('server')), 8000);
    token.timers.add(timer);
    token.aborters.add(abort);
    ws.onopen = () => finish(null);
    ws.onerror = () => finish(new SessionError('server'));
    ws.onclose = () => finish(new SessionError('server'));
  });
}

async function connectWebSocket(token, hooks) {
  if (!window.AudioWorkletNode || !window.AudioContext || typeof WebSocket !== 'function') {
    throw new SessionError('unsupported');
  }
  await openMicrophone(token);
  const ctx = createAudioContext({ sampleRate: 16000 });
  token.ctxs.push(ctx);
  await startAudioContext(ctx);
  if (token.cancelled) throw CANCELLED;
  if (!ctx.audioWorklet) throw new SessionError('unsupported');
  await loadWorklets(ctx);
  if (token.cancelled) throw CANCELLED;

  const micSource = ctx.createMediaStreamSource(token.micStream);
  token.micAnalyser = tapAnalyser(ctx, micSource, 512, true);
  const capture = new AudioWorkletNode(ctx, 'parrot-capture', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
  });
  const sink = ctx.createGain();
  sink.gain.value = 0;
  micSource.connect(capture);
  capture.connect(sink);
  sink.connect(ctx.destination);
  const player = new AudioWorkletNode(ctx, 'parrot-player', {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
  });
  token.parrotAnalyser = tapAnalyser(ctx, player, 256, false);

  const ws = new WebSocket(talkSocketUrl());
  token.ws = ws;
  ws.binaryType = 'arraybuffer';
  await waitForSocketOpen(token, ws);
  if (token.cancelled) throw CANCELLED;

  capture.port.onmessage = (event) => {
    if (token.cancelled || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64000) return;
    try { ws.send(event.data); } catch (_) {}
  };
  ws.onmessage = (event) => {
    if (token.cancelled) return;
    if (typeof event.data === 'string') {
      if (event.data.length > 256) return;
      let message;
      try { message = JSON.parse(event.data); } catch (_) { return; }
      if (message && message.type === 'flush') player.port.postMessage({ type: 'flush' });
      return;
    }
    if (event.data instanceof ArrayBuffer && event.data.byteLength === 640) {
      const view = new DataView(event.data);
      const samples = new Float32Array(320);
      for (let i = 0; i < 320; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      player.port.postMessage({ type: 'push', samples }, [samples.buffer]);
    }
  };
  const lost = () => { if (!token.cancelled) hooks.fail('server'); };
  ws.onerror = lost;
  ws.onclose = lost;
  hooks.ready();
}
