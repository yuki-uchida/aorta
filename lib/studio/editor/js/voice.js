// Microphone calls for the test run: getUserMedia -> RTCPeerConnection (one audio transceiver,
// G722/PCMU/PCMA preferred) -> wait for ICE -> POST /api/offer with X-Session -> play the answer.

const voice = { pc: null, stream: null, active: false, starting: false, gen: 0, mode: '' };

const VOICE_TEXTS = {
  mic: L('Getting the microphone ready…', 'マイクを準備しています…'),
  connecting: L('Connecting to the server…', 'サーバーと接続しています…'),
  listening: L('In a call: listening. Please speak.', '通話中：聞き取り中です。どうぞ話してください。'),
  talking: L('In a call: the agent is speaking.', '通話中：エージェントが話しています。'),
  busy: L('In a call: calling the outside service.', '通話中：外部に問い合わせています。'),
  error: '',
};

function voiceSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection);
}

function voiceSetText(mode, text) {
  const el = document.getElementById('try-voice-state');
  if (!el) return;
  voice.mode = mode || '';
  el.textContent = text === undefined ? (VOICE_TEXTS[mode] || '') : text;
  el.className = 'voice-state' + (mode ? ' ' + mode : '');
  el.hidden = !el.textContent;
}

function voiceSetButton(label, pressed, disabled) {
  const b = document.getElementById('try-mic');
  if (!b) return;
  b.textContent = label;
  b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  b.disabled = !!disabled;
}

function voiceTurn(kind) {
  if (!voice.active) return;
  if (kind === 'listen') voiceSetText('listening');
  else if (kind === 'say') voiceSetText('talking');
  else if (kind === 'call') voiceSetText('busy');
}

function voiceRelease() {
  if (voice.pc) {
    try { voice.pc.ontrack = null; voice.pc.onconnectionstatechange = null; voice.pc.close(); } catch (e) { /* already closed */ }
    voice.pc = null;
  }
  if (voice.stream) {
    for (const t of voice.stream.getTracks()) { try { t.stop(); } catch (e) { /* already stopped */ } }
    voice.stream = null;
  }
  const remote = document.getElementById('try-remote');
  if (remote) { try { remote.pause(); } catch (e) { /* nothing playing */ } remote.srcObject = null; }
}

function stopVoice() {
  voice.gen += 1;
  voice.active = false;
  voice.starting = false;
  voiceRelease();
  voiceSetButton(L('Speak with microphone', 'マイクで話す'), false, false);
  voiceSetText('', '');
}

// G722, PCMU and PCMA first, the rest in the browser's order. Silently skipped when unsupported.
function preferVoiceCodecs(transceiver) {
  if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;
  if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
  const caps = RTCRtpSender.getCapabilities('audio');
  if (!caps || !caps.codecs) return;
  const order = ['G722', 'PCMU', 'PCMA'];
  const codecs = caps.codecs.slice();
  const rank = function (c) {
    const name = String(c.mimeType || '').split('/')[1].toUpperCase();
    const i = order.indexOf(name);
    return i < 0 ? order.length : i;
  };
  codecs.sort(function (a, b) { return rank(a) - rank(b); });
  try { transceiver.setCodecPreferences(codecs); } catch (e) { /* browser refused the list; keep defaults */ }
}

function waitForIce(pc) {
  return new Promise(function (resolve) {
    if (pc.iceGatheringState === 'complete') { resolve(); return; }
    let settled = false;
    const finish = function () {
      if (settled) return;
      settled = true;
      try { pc.removeEventListener('icegatheringstatechange', check); } catch (e) { /* ignore */ }
      resolve();
    };
    const check = function () { if (pc.iceGatheringState === 'complete') finish(); };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(finish, 3000);
  });
}

function parseAnswer(text) {
  const t = String(text || '').trim();
  if (t.charAt(0) === '{') {
    try {
      const j = JSON.parse(t);
      if (j && typeof j.sdp === 'string') return j.sdp;
      if (j && typeof j.answer === 'string') return j.answer;
    } catch (e) { /* not JSON; use as is */ }
  }
  return text;
}

async function startVoice() {
  if (voice.starting || voice.active) return;
  if (!tryRun.running || !tryRun.ws) {
    voiceSetText('error', L('Start the conversation with Start with these values before using the microphone.', '先に「この内容で始める」で会話を始めてから、マイクを使ってください。'));
    return;
  }
  if (!voiceSupported()) {
    voiceSetText('error', L("This browser can't make microphone calls. Type instead.", 'このブラウザではマイク通話を使えません。文字で入力してください。'));
    return;
  }
  const gen = ++voice.gen;
  voice.starting = true;
  voiceSetButton(L('Preparing…', '準備中…'), false, true);
  voiceSetText('mic');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    if (voice.gen !== gen) return;
    voice.starting = false;
    voiceSetButton(L('Speak with microphone', 'マイクで話す'), false, false);
    voiceSetText('error', L("Can't use the microphone. In the browser, use the microphone icon at the left of the address bar to allow microphone use for this page.", 'マイクを使えません。ブラウザのアドレスバーの左にあるマイクの印から、このページのマイク使用を「許可」にしてください。'));
    return;
  }
  if (voice.gen !== gen || !tryRun.running || !tryRun.sessionId) {
    for (const t of stream.getTracks()) { try { t.stop(); } catch (e) { /* ignore */ } }
    return;
  }
  voice.stream = stream;
  const track = stream.getAudioTracks()[0] || null;
  let pc;
  try { pc = new RTCPeerConnection({ iceServers: [] }); }
  catch (e) {
    voice.starting = false;
    voiceRelease();
    voiceSetButton(L('Speak with microphone', 'マイクで話す'), false, false);
    voiceSetText('error', L("This browser can't start a call. Type instead.", 'このブラウザでは通話を始められません。文字で入力してください。'));
    return;
  }
  voice.pc = pc;
  const remote = document.getElementById('try-remote');
  pc.ontrack = function (ev) {
    const remoteStream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
    remote.srcObject = remoteStream;
    const p = remote.play();
    if (p && p.catch) p.catch(function () { /* autoplay is allowed after a click; nothing else to do */ });
  };
  pc.onconnectionstatechange = function () {
    if (!voice.active || voice.pc !== pc) return;
    const st = pc.connectionState;
    if (st === 'failed' || st === 'disconnected' || st === 'closed') {
      voice.active = false;
      voiceRelease();
      voiceSetButton(L('Speak with microphone', 'マイクで話す'), false, false);
      voiceSetText('error', L('The call ended. Press Speak with microphone again.', '通話が切れました。もう一度「マイクで話す」を押してください。'));
    }
  };
  try {
    const trans = pc.addTransceiver('audio', { direction: 'sendrecv' });
    if (track) await trans.sender.replaceTrack(track);
    preferVoiceCodecs(trans);
    voiceSetText('connecting');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIce(pc);
    if (voice.gen !== gen) return;
    const sdp = pc.localDescription && pc.localDescription.sdp ? pc.localDescription.sdp : offer.sdp;
    const res = await fetch('/api/offer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', 'X-Session': tryRun.sessionId },
      body: sdp,
    });
    if (!res.ok) throw new Error(L('The server returned ' + res.status + '.', 'サーバーが ' + res.status + ' を返しました'));
    const answer = parseAnswer(await res.text());
    if (voice.gen !== gen) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    if (voice.gen !== gen) return;
    voice.starting = false;
    voice.active = true;
    voiceSetButton(L('End the call', '通話を終える'), true, false);
    voiceTurn(tryRun.awaiting ? 'listen' : 'say');
  } catch (err) {
    if (voice.gen !== gen) return;
    voice.starting = false;
    voice.active = false;
    voiceRelease();
    voiceSetButton(L('Speak with microphone', 'マイクで話す'), false, false);
    voiceSetText('error', L('Could not start the call. Check that the server supports WebRTC.', '通話を始められませんでした。サーバーがWebRTCに対応しているか確かめてください。'));
  }
}

function toggleVoice() {
  if (voice.active) stopVoice();
  else startVoice();
}

function initVoice() {
  document.getElementById('try-mic').addEventListener('click', toggleVoice);
  voiceSetText('', '');
}
