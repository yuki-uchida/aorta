// Dedicated OpenAI-compatible fake AI server for interruption benchmarks.
// Classifies uploaded STT WAV recordings against utterances A and B, returns distinct transcripts and replies,
// synthesizes 6 s of 700 Hz audio for reply A and 2 s of 1300 Hz audio for reply B, and exposes /_bench/stats.
import http from 'node:http';
import { loadUtterances } from './audio.mjs';
import {
  ANSWER_A_HZ,
  ANSWER_A_MS,
  ANSWER_B_HZ,
  ANSWER_B_MS,
  RATE_TTS,
  REPLY_A,
  REPLY_B,
  TEXT_A,
  TEXT_B,
  classifyUtterance,
  parseWavPcm16,
  synthesizeTonePcm16,
} from './protocol.mjs';

const USAGE = { prompt_tokens: 9, completion_tokens: 15, total_tokens: 24 };

/** Extracts the uploaded `file` WAV buffer from a multipart/form-data request body. */
export function extractMultipartWav(body, contentType = '') {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (match) {
    const boundary = Buffer.from(`--${match[1] ?? match[2]}`);
    let pos = body.indexOf(boundary);
    while (pos >= 0) {
      const headStart = pos + boundary.length + 2;
      const headEnd = body.indexOf(Buffer.from('\r\n\r\n'), headStart);
      if (headEnd < 0) break;
      const headers = body.subarray(headStart, headEnd).toString('utf8');
      const next = body.indexOf(boundary, headEnd + 4);
      const partEnd = next >= 2 ? next - 2 : body.length;
      if (/name="file"/i.test(headers) || /filename=/i.test(headers)) {
        return body.subarray(headEnd + 4, partEnd);
      }
      pos = next;
    }
  }
  const riff = body.indexOf(Buffer.from('RIFF'));
  return riff >= 0 ? body.subarray(riff) : null;
}

function lastUserText(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'user') continue;
    const content = messages[i].content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join(' ');
    }
  }
  return '';
}

function chunk(choices, more = {}) {
  return `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices, ...more })}\n\n`;
}

/** Starts the interruption fake AI server on `port` (0 picks a free port). */
export async function startInterruptFakeAi({ port = 0, soundDir } = {}) {
  const { sigA, sigB } = loadUtterances(soundDir);
  const pcmA = synthesizeTonePcm16(ANSWER_A_HZ, ANSWER_A_MS, RATE_TTS);
  const pcmB = synthesizeTonePcm16(ANSWER_B_HZ, ANSWER_B_MS, RATE_TTS);
  const bufA = Buffer.from(pcmA.buffer, pcmA.byteOffset, pcmA.byteLength);
  const bufB = Buffer.from(pcmB.buffer, pcmB.byteOffset, pcmB.byteLength);

  const stats = { sttA: 0, sttB: 0, sttUnknown: 0, llmA: 0, llmB: 0, ttsA: 0, ttsB: 0, aborted: 0 };

  const json = (res, value, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/_bench/stats') {
      json(res, stats);
      return;
    }

    req.on('close', () => {
      if (!res.writableEnded) stats.aborted++;
    });

    const parts = [];
    try {
      for await (const part of req) parts.push(part);
    } catch {
      return;
    }
    const body = Buffer.concat(parts);

    if (pathname === '/v1/audio/transcriptions') {
      const wav = extractMultipartWav(body, req.headers['content-type'] ?? '');
      let kind = 'unknown';
      if (wav) {
        try {
          const parsed = parseWavPcm16(wav);
          kind = classifyUtterance(parsed.samples, parsed.sampleRate, sigA, sigB);
        } catch {
          kind = 'unknown';
        }
      }
      if (kind === 'B') {
        stats.sttB++;
        json(res, { text: TEXT_B });
      } else if (kind === 'A') {
        stats.sttA++;
        json(res, { text: TEXT_A });
      } else {
        stats.sttUnknown++;
        json(res, { text: '' });
      }
      return;
    }

    if (pathname === '/v1/chat/completions') {
      const asked = JSON.parse(body.toString('utf8'));
      const user = lastUserText(asked.messages).toLowerCase();
      const isB = user.includes('four people') || user.includes('eight') || user.includes(TEXT_B.toLowerCase());
      const answer = isB ? REPLY_B : REPLY_A;
      if (isB) stats.llmB++;
      else stats.llmA++;

      if (!asked.stream) {
        json(res, {
          id: 'c1',
          object: 'chat.completion',
          created: 1,
          model: 'fake',
          choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
          usage: USAGE,
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(chunk([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]));
      for (const word of answer.match(/\S+\s*/g) ?? []) {
        res.write(chunk([{ index: 0, delta: { content: word }, finish_reason: null }]));
      }
      res.write(chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]));
      if (asked.stream_options?.include_usage) res.write(chunk([], { usage: USAGE }));
      res.end('data: [DONE]\n\n');
      return;
    }

    if (pathname === '/v1/audio/speech') {
      const sent = JSON.parse(body.toString('utf8'));
      if (sent.response_format !== 'pcm') {
        res.writeHead(400).end('only pcm');
        return;
      }
      const input = String(sent.input ?? '').toLowerCase();
      const isB = input.includes('four people') || input.includes('at eight') || input.includes(REPLY_B.toLowerCase());
      if (isB) stats.ttsB++;
      else stats.ttsA++;
      res.writeHead(200, { 'Content-Type': 'audio/pcm' });
      res.end(isB ? bufB : bufA);
      return;
    }

    json(res, {}, 404);
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    stats,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

if (process.argv[1]?.endsWith('fake_ai.mjs')) {
  const port = Number(process.argv[2] ?? 18000);
  const soundDir = process.argv[3];
  await startInterruptFakeAi({ port, soundDir });
  console.log('ready');
}
