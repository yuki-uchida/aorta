const CANCELLED = { cancelled: true };

class SessionError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// Gives the token its microphone. A person who stopped before the browser answered gets it closed again.
async function openMicrophone(token) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new SessionError('mic');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (err) {
    const name = err && err.name;
    const denied = name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError';
    throw new SessionError(denied ? 'denied' : 'mic');
  }
  if (!stream.getAudioTracks().length) {
    stopStream(stream);
    throw new SessionError('mic');
  }
  if (token.cancelled) {
    stopStream(stream);
    throw CANCELLED;
  }
  token.micStream = stream;
}

function stopStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch (_) {}
  }
}

function createAudioContext(options) {
  try { return new AudioContext(options); } catch (_) { throw new SessionError('audio'); }
}

async function startAudioContext(ctx) {
  try { await ctx.resume(); } catch (_) { throw new SessionError('audio'); }
  if (ctx.state !== 'running') throw new SessionError('audio');
}

function closeAudioContext(ctx) {
  if (!ctx) return;
  try { ctx.close().catch(() => {}); } catch (_) {}
}

function tapAnalyser(ctx, source, fftSize, keepSilent) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = fftSize;
  source.connect(analyser);
  if (keepSilent) {
    const mute = ctx.createGain();
    mute.gain.value = 0;
    analyser.connect(mute);
    mute.connect(ctx.destination);
  } else {
    analyser.connect(ctx.destination);
  }
  return analyser;
}
