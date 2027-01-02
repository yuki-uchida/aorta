// Reactive WebSocket caller for interruption benchmarks.
// Usage: node interrupt/websocket.mjs KIND URL CALLS [SOUND_DIR]
// The last line on stdout is JSON with per-call summaries and any transport errors.
import { START } from '../callers/flow.mjs';
import { loadUtterances } from './audio.mjs';
import { CALL_DEADLINE_MS, FRAME_IN, FRAME_MS, PRE_QUIET_MS, RATE_IN, WS_PREBUFFER_MS } from './protocol.mjs';
import { InterruptCall } from './scorer.mjs';

const samplesOf = (bytes) => new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~1)));

function parseMessage(kind, data, errors) {
  if (typeof data === 'string') {
    let json = null;
    try {
      json = JSON.parse(data);
    } catch {
      return { pcm: null, flush: false };
    }
    if (kind === 'aorta' && json?.type === 'error') errors.push(data);
    if (kind === 'ten') {
      if (json?.type === 'cmd' && json?.name === 'flush') return { pcm: null, flush: true };
      if (json?.type === 'flush') return { pcm: null, flush: true };
      if (json?.type === 'audio' && json?.audio) {
        return { pcm: samplesOf(Buffer.from(json.audio, 'base64')), flush: false };
      }
      return { pcm: null, flush: false };
    }
    if (json?.type === 'flush') return { pcm: null, flush: true };
    return { pcm: null, flush: false };
  }

  const bytes = new Uint8Array(data);
  // Pipecat 0.0.98 uses a binary-only WebSocket transport; a 1-byte 0x00 frame signals flush.
  if (kind === 'pipecat' && bytes.byteLength === 1 && bytes[0] === 0) {
    return { pcm: null, flush: true };
  }
  if (bytes.byteLength >= 2) {
    return { pcm: samplesOf(bytes), flush: false };
  }
  return { pcm: null, flush: false };
}

const KINDS = {
  aorta: {
    rate: RATE_IN,
    url: (base) => base,
    start: (ws) => ws.send(START),
    pack: (frame) => frame,
  },
  pipecat: {
    rate: RATE_IN,
    url: (base) => base,
    start: () => {},
    pack: (frame) => frame,
  },
  ten: {
    rate: 24000,
    url: (base, i) => base.replace('PORT', String(19000 + i)),
    start: () => {},
    pack: (frame) => JSON.stringify({ audio: Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString('base64') }),
  },
};

/** Runs `calls` reactive interruption calls over WebSocket and returns `{ calls, errors }`. */
export async function runWebsocketInterrupt({
  kind,
  url,
  calls = 1,
  soundDir,
  deadlineMs = CALL_DEADLINE_MS,
  prebufferMs = WS_PREBUFFER_MS,
  onReady,
}) {
  const how = KINDS[kind];
  if (!how) throw new Error(`unknown WebSocket kind: ${kind}`);
  const { aPcm, bPcm, quiet } = loadUtterances(soundDir);
  const aFrames = aPcm.length / FRAME_IN;
  const bFrames = bPcm.length / FRAME_IN;
  const preFrames = Math.round(PRE_QUIET_MS / FRAME_MS);
  const errors = [];
  let finishing = false;

  const list = Array.from({ length: calls }, (_, i) => ({
    index: i,
    tracker: new InterruptCall({ sampleRate: how.rate, prebufferMs }),
    ws: null,
    ready: false,
    origin: 0,
    sent: 0,
    phase: 'pre',
    phaseFrame: 0,
    done: false,
  }));

  const startedAt = performance.now();
  const hardEnd = startedAt + deadlineMs;

  for (const call of list) {
    const ws = new WebSocket(how.url(url, call.index));
    ws.binaryType = 'arraybuffer';
    call.ws = ws;
    ws.onopen = () => {
      how.start(ws);
      call.origin = performance.now();
      call.ready = true;
    };
    ws.onerror = () => {
      if (!finishing) call.tracker.disconnectError = 'WebSocket error';
    };
    ws.onclose = (e) => {
      call.ready = false;
      if (!finishing && !call.done) {
        const msg = `call ${call.index} closed early: ${e.code} ${e.reason}`;
        call.tracker.disconnectError = msg;
        errors.push(msg);
      }
    };
    ws.onmessage = (e) => {
      const now = performance.now();
      const { pcm, flush } = parseMessage(kind, e.data, errors);
      if (flush) call.tracker.onRemoteFlush(now);
      if (pcm) call.tracker.hearPcm(now, pcm);
    };
  }

  onReady?.();

  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const now = performance.now();
      let allDone = true;
      for (const call of list) {
        if (call.done) continue;
        call.tracker.tick(now);
        if (call.tracker.isComplete(now)) {
          call.done = true;
          continue;
        }
        allDone = false;
        while (call.ready && now >= call.origin + call.sent * FRAME_MS) {
          let frame = quiet;
          if (call.phase === 'pre') {
            if (call.phaseFrame >= preFrames) {
              call.phase = 'sendA';
              call.phaseFrame = 0;
            } else {
              call.phaseFrame++;
            }
          }
          if (call.phase === 'sendA') {
            if (call.phaseFrame < aFrames) {
              frame = aPcm.subarray(call.phaseFrame * FRAME_IN, (call.phaseFrame + 1) * FRAME_IN);
              call.phaseFrame++;
            } else {
              call.phase = 'waitA';
              call.phaseFrame = 0;
            }
          }
          if (call.phase === 'waitA') {
            if (call.tracker.readyToInterrupt(now)) {
              call.phase = 'sendB';
              call.phaseFrame = 0;
            }
          }
          if (call.phase === 'sendB') {
            if (call.phaseFrame < bFrames) {
              frame = bPcm.subarray(call.phaseFrame * FRAME_IN, (call.phaseFrame + 1) * FRAME_IN);
              if (call.phaseFrame === 0) call.tracker.markInterruptStart(now);
              call.phaseFrame++;
              if (call.phaseFrame === bFrames) call.tracker.markInterruptEnd(now);
            } else {
              call.phase = 'waitB';
              call.phaseFrame = 0;
            }
          }
          call.ws.send(how.pack(frame));
          call.sent++;
        }
      }
      if (allDone || now >= hardEnd) {
        finishing = true;
        clearInterval(timer);
        for (const call of list) {
          try {
            call.ws?.close();
          } catch {
            // Already closed.
          }
        }
        resolve();
      }
    }, 4);
  });

  const endAt = performance.now();
  const summaries = list.map((call) => call.tracker.summary(endAt));
  return { calls: summaries, errors };
}

if (process.argv[1]?.endsWith('websocket.mjs')) {
  const [kind, url, callsText, soundDir] = process.argv.slice(2);
  const calls = Number(callsText ?? 1);
  const result = await runWebsocketInterrupt({
    kind,
    url,
    calls,
    soundDir,
    onReady: () => console.log('ready'),
  });
  console.log(JSON.stringify(result));
  setTimeout(() => process.exit(0), 150);
}
