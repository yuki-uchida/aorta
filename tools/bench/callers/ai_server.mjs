// OpenAI's transcription, chat and speech over HTTP, as the contestants use them. Each answers at once.
import http from 'node:http';

const USAGE = { prompt_tokens: 9, completion_tokens: 15, total_tokens: 24 };

const json = (res, value) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(value));
};
const chunk = (choices, more) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices, ...more })}\n\n`;

function chat(res, asked, answer) {
  if (!asked.stream) {
    const message = { role: 'assistant', content: answer };
    json(res, { id: 'c1', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, message, finish_reason: 'stop' }], usage: USAGE });
    return;
  }
  const say = (delta, finish_reason = null) => res.write(chunk([{ index: 0, delta, finish_reason }]));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  say({ role: 'assistant', content: '' });
  for (const word of answer.match(/\S+\s*/g)) say({ content: word });
  say({}, 'stop');
  if (asked.stream_options?.include_usage) res.write(chunk([], { usage: USAGE }));
  res.end('data: [DONE]\n\n');
}

function speech(res, { input, response_format }, speak) {
  if (response_format !== 'pcm') {
    res.writeHead(400).end('only pcm');
    return;
  }
  res.setHeader('Content-Type', 'audio/pcm');
  res.end(speak(input));
}

/**
 * Serves the three at 127.0.0.1. `transcribe` gets the body of the request and its content type and says what was said,
 * `answer` gets the messages of the chat and says what the assistant says, and `speak` turns a text into 24 kHz PCM.
 */
export function serveAi(port, { transcribe, answer, speak }) {
  const answers = {
    '/v1/audio/transcriptions': async (res, sent, type) => json(res, { text: await transcribe(sent, type) }),
    '/v1/chat/completions': (res, sent) => { const asked = JSON.parse(sent); chat(res, asked, answer(asked.messages)); },
    '/v1/audio/speech': (res, sent) => speech(res, JSON.parse(sent), speak),
  };
  const server = http.createServer(async (req, res) => {
    const parts = [];
    try {
      for await (const part of req) parts.push(part);
    } catch {
      return; // The contestant dropped the request, as one does when the caller speaks again.
    }
    const reply = answers[req.url.split('?')[0]];
    if (reply) await reply(res, Buffer.concat(parts), req.headers['content-type']);
    else res.writeHead(404).end('{}');
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
