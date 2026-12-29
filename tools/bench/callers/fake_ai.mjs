// The AI services that every contestant uses: OpenAI's transcription, chat and speech over HTTP. Each answers at once.
import http from 'node:http';
import { RATE_OUT, readWav, trimmed } from './speech.mjs';

const SAID = 'I would like to book a table for two this evening';
const ANSWER = 'Of course, that is no problem. Your table for two is booked for seven.';
const MS_PER_CHAR = 60;
const USAGE = { prompt_tokens: 9, completion_tokens: 15, total_tokens: 24 };

// It begins at once, so that every wait for it is the contestant's.
const spoken = trimmed(readWav('answer.wav'), RATE_OUT / 50, 200);
const voice = Buffer.from(spoken.buffer, spoken.byteOffset, spoken.byteLength);

const json = (res, value) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(value));
};
const chunk = (choices, more) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices, ...more })}\n\n`;

function chat(res, asked) {
  if (!asked.stream) {
    const message = { role: 'assistant', content: ANSWER };
    json(res, { id: 'c1', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, message, finish_reason: 'stop' }], usage: USAGE });
    return;
  }
  const say = (delta, finish_reason = null) => res.write(chunk([{ index: 0, delta, finish_reason }]));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  say({ role: 'assistant', content: '' });
  for (const word of ANSWER.match(/\S+\s*/g)) say({ content: word });
  say({}, 'stop');
  if (asked.stream_options?.include_usage) res.write(chunk([], { usage: USAGE }));
  res.end('data: [DONE]\n\n');
}

function speech(res, { input, response_format }) {
  if (response_format !== 'pcm') {
    res.writeHead(400).end('only pcm');
    return;
  }
  const bytes = input.trim().length * MS_PER_CHAR * (RATE_OUT / 1000) * 2;
  res.setHeader('Content-Type', 'audio/pcm');
  res.end(voice.subarray(0, Math.min(voice.length, bytes)));
}

const ANSWERS = {
  '/v1/audio/transcriptions': (res) => json(res, { text: SAID }),
  '/v1/chat/completions': (res, sent) => chat(res, JSON.parse(sent)),
  '/v1/audio/speech': (res, sent) => speech(res, JSON.parse(sent)),
};

http.createServer(async (req, res) => {
  const parts = [];
  try {
    for await (const part of req) parts.push(part);
  } catch {
    return; // The contestant dropped the request, as one does when the caller speaks again.
  }
  const answer = ANSWERS[req.url.split('?')[0]];
  if (answer) answer(res, Buffer.concat(parts));
  else res.writeHead(404).end('{}');
}).listen(Number(process.argv[2]), '127.0.0.1', () => console.log('ready'));
