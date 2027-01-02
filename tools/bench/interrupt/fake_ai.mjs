// node fake_ai.mjs PORT : the AI services for calls that are interrupted. Reply B comes only after the caller's second
// utterance was transcribed as a whole.
import { fileURLToPath } from 'node:url';
import { decodeWav, encodePcm16, rms, tone } from '../../e2e/audio.mjs';
import { serveAi } from '../callers/ai_server.mjs';
import { RATE, RATE_OUT } from '../callers/speech.mjs';
import { utterances } from './microphone.mjs';
import { REPLY_A, REPLY_B, SAID_A, SAID_B, TONES } from './protocol.mjs';

const LOUD = 0.01;

/** Seconds from the first loud 20 ms to the last. */
function spokenSeconds({ sampleRate, samples }) {
  const size = sampleRate / 50;
  const loud = [];
  for (let i = 0; i + size <= samples.length; i += size) if (rms(samples.subarray(i, i + size)) > LOUD) loud.push(i);
  return loud.length ? (loud.at(-1) + size - loud[0]) / sampleRate : 0;
}

/** The services for a caller who says `a` and then `b`, which is longer. They tell the two apart by their length. */
export function startAi(port, [a, b]) {
  const limit = (a.length + b.length) / 2 / RATE;
  const voices = new Map(Object.entries(TONES).map(([text, { hz, ms }]) =>
    [text, encodePcm16(tone(hz, ms, { sampleRate: RATE_OUT, amplitude: 0.25, fadeMs: 10 }))]));
  return serveAi(port, {
    async transcribe(body, type) {
      const form = await new Response(body, { headers: { 'Content-Type': type } }).formData();
      const seconds = spokenSeconds(decodeWav(Buffer.from(await form.get('file').arrayBuffer())));
      if (seconds === 0) return '';
      return seconds > limit ? SAID_B : SAID_A;
    },
    answer: (messages) => (JSON.stringify(messages.findLast(({ role }) => role === 'user')).includes(SAID_B) ? REPLY_B : REPLY_A),
    speak: (input) => voices.get(input.trim()) ?? Buffer.alloc(0),
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startAi(Number(process.argv[2]), utterances());
  console.log('ready');
}
