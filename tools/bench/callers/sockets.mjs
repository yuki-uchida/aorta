// What each contestant wants and sends over WebSocket.
import { RATE } from './speech.mjs';
import { START } from './flow.mjs';

const samples = (b) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1)));

/** `unpack` has the sound in a message or `null`, and `isFlush` says whether it tells the page to drop the sound that it stored. */
export function socketOf(kind, url, errors) {
  // Binary messages of 16-bit samples both ways.
  const raw = {
    rate: RATE,
    url: () => url,
    start: () => {},
    pack: (f) => f,
    unpack: (m) => (typeof m === 'string' ? null : samples(new Uint8Array(m))),
    isFlush: (m) => typeof m === 'string' && JSON.parse(m).type === 'flush',
  };
  const kinds = {
    pipecat: raw,
    aorta: {
      ...raw,
      start: (ws) => ws.send(START),
      unpack: (m) => { if (typeof m === 'string' && JSON.parse(m).type === 'error') errors.push(m); return raw.unpack(m); },
    },
    // One port for each call, and JSON around the audio.
    ten: {
      rate: 24000,
      url: (i) => url.replace('PORT', String(19000 + i)),
      start: () => {},
      pack: (f) => JSON.stringify({ audio: Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64') }),
      unpack: (m) => { const { type, audio } = JSON.parse(m); return type === 'audio' && audio ? samples(Buffer.from(audio, 'base64')) : null; },
      isFlush: (m) => { const { type, name } = JSON.parse(m); return type === 'cmd' && name === 'flush'; },
    },
  };
  return kinds[kind];
}
