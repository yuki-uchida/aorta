// node fake_ai.mjs PORT : the AI services that every contestant uses.
import { serveAi } from './ai_server.mjs';
import { RATE_OUT, readWav, trimmed } from './speech.mjs';

const SAID = 'I would like to book a table for two this evening';
const ANSWER = 'Of course, that is no problem. Your table for two is booked for seven.';
const MS_PER_CHAR = 60;

// It begins at once, so that every wait for it is the contestant's.
const spoken = trimmed(readWav('answer.wav'), RATE_OUT / 50, 200);
const voice = Buffer.from(spoken.buffer, spoken.byteOffset, spoken.byteLength);

await serveAi(Number(process.argv[2]), {
  transcribe: () => SAID,
  answer: () => ANSWER,
  speak: (input) => voice.subarray(0, Math.min(voice.length, input.trim().length * MS_PER_CHAR * (RATE_OUT / 1000) * 2)),
});
console.log('ready');
