function preferAudioCodecs(transceiver) {
  if (typeof transceiver.setCodecPreferences !== 'function') return;
  if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
  let caps;
  try { caps = RTCRtpSender.getCapabilities('audio'); } catch (_) { return; }
  if (!caps || !caps.codecs || !caps.codecs.length) return;
  const order = ['g722', 'pcmu', 'pcma'];
  const rank = (codec) => {
    const index = order.indexOf((String(codec.mimeType || '').split('/')[1] || '').toLowerCase());
    return index < 0 ? order.length : index;
  };
  const sorted = caps.codecs.slice().sort((a, b) => rank(a) - rank(b));
  try {
    transceiver.setCodecPreferences(sorted);
  } catch (_) {
    try { transceiver.setCodecPreferences(sorted.filter((c) => rank(c) < order.length)); } catch (_) {}
  }
}

function applyLowLatency(receiver) {
  if (!receiver) return;
  try { if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0; } catch (_) {}
  try { if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0; } catch (_) {}
}

async function waitForIceGathering(token, pc, limitMs) {
  const until = performance.now() + limitMs;
  while (pc.iceGatheringState !== 'complete' && performance.now() < until) {
    if (token.cancelled) throw CANCELLED;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (token.cancelled) throw CANCELLED;
}

async function waitForConnected(token, pc) {
  const until = performance.now() + 10000;
  while (true) {
    if (token.cancelled) throw CANCELLED;
    const state = pc.connectionState;
    if (state === 'connected') return;
    if (state === 'failed' || state === 'closed') throw new SessionError('server');
    if (performance.now() >= until) throw new SessionError('timeout');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function connectWebRtc(token, hooks) {
  if (typeof RTCPeerConnection !== 'function' || !window.AudioContext) throw new SessionError('unsupported');
  await openMicrophone(token);
  const micCtx = createAudioContext();
  token.ctxs.push(micCtx);
  await startAudioContext(micCtx);
  if (token.cancelled) throw CANCELLED;
  const micSource = micCtx.createMediaStreamSource(token.micStream);
  token.micAnalyser = tapAnalyser(micCtx, micSource, 512, true);

  const pc = new RTCPeerConnection({ iceServers: [] });
  token.pc = pc;
  const track = token.micStream.getAudioTracks()[0];
  const transceiver = pc.addTransceiver(track, { direction: 'sendrecv', streams: [token.micStream] });
  preferAudioCodecs(transceiver);
  applyLowLatency(transceiver.receiver);

  pc.ontrack = (event) => {
    if (token.cancelled) return;
    const stream = event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track]);
    el.audio.srcObject = stream;
    const playing = el.audio.play();
    if (playing && typeof playing.catch === 'function') {
      playing.catch(() => { if (!token.cancelled) hooks.fail('audio'); });
    }
    if (event.track) {
      event.track.addEventListener('ended', () => { if (!token.cancelled) hooks.fail('server'); });
    }
    try {
      if (!token.remoteCtx) {
        token.remoteCtx = new AudioContext();
        token.ctxs.push(token.remoteCtx);
        token.remoteCtx.resume().catch(() => {});
      }
      if (!token.remoteAnalyser) {
        const remoteSource = token.remoteCtx.createMediaStreamSource(stream);
        token.remoteAnalyser = tapAnalyser(token.remoteCtx, remoteSource, 256, true);
        token.parrotAnalyser = token.remoteAnalyser;
      }
    } catch (_) {}
    applyLowLatency(event.receiver);
  };

  const offer = await pc.createOffer();
  if (token.cancelled) throw CANCELLED;
  await pc.setLocalDescription(offer);
  if (token.cancelled) throw CANCELLED;
  await waitForIceGathering(token, pc, 1000);
  if (token.cancelled) throw CANCELLED;
  if (!pc.localDescription || !pc.localDescription.sdp) throw new SessionError('server');

  const controller = new AbortController();
  const abortFetch = () => controller.abort();
  const fetchTimer = setTimeout(() => controller.abort(), 10000);
  token.timers.add(fetchTimer);
  token.aborters.add(abortFetch);
  let response;
  try {
    response = await fetch('/offer', {
      method: 'POST', headers: { 'Content-Type': 'application/sdp' },
      body: pc.localDescription.sdp, cache: 'no-store', signal: controller.signal,
    });
  } catch (_) {
    if (token.cancelled) throw CANCELLED;
    throw new SessionError('server');
  } finally {
    clearTimeout(fetchTimer);
    token.timers.delete(fetchTimer);
    token.aborters.delete(abortFetch);
  }
  if (token.cancelled) throw CANCELLED;
  if (!response.ok) throw new SessionError('server');
  let answer;
  try {
    answer = await response.text();
  } catch (_) {
    if (token.cancelled) throw CANCELLED;
    throw new SessionError('server');
  }
  if (token.cancelled) throw CANCELLED;
  if (!answer || answer.length > 65536) throw new SessionError('answer');
  try {
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  } catch (_) {
    if (token.cancelled) throw CANCELLED;
    throw new SessionError('answer');
  }
  if (token.cancelled) throw CANCELLED;
  await waitForConnected(token, pc);
  if (token.cancelled) throw CANCELLED;

  let disconnectTimer = 0;
  pc.onconnectionstatechange = () => {
    if (token.cancelled) return;
    const state = pc.connectionState;
    if (state === 'failed' || state === 'closed') {
      hooks.fail('server');
    } else if (state === 'disconnected') {
      if (!disconnectTimer) {
        disconnectTimer = setTimeout(() => {
          disconnectTimer = 0;
          if (!token.cancelled && pc.connectionState !== 'connected') hooks.fail('server');
        }, 3000);
        token.timers.add(disconnectTimer);
      }
    } else if (state === 'connected' && disconnectTimer) {
      clearTimeout(disconnectTimer);
      token.timers.delete(disconnectTimer);
      disconnectTimer = 0;
    }
  };
  if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
    hooks.fail('server');
    return;
  }
  hooks.ready();
}
