// An OpenAI-compatible stand-in for the language model, speech recognizer and
// speech synthesizer, plus /book for studio flows. Everything is scripted by tests.
import http from 'node:http';
import { decodeWav, encodeWav, encodePcm16, tone } from './audio.mjs';

export const SPEECH_SAMPLE_RATE = 24000;
export const SPEECH_MS_PER_CHAR = 60;
const BODY_LIMIT = 16 * 1024 * 1024;

/** Pitch in Hz (300..1790, steps of 10) that the fake synthesizer uses for text. */
export function fakeSpeechFrequency(text) {
  let hash = 0x811c9dc5;
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    for (const byte of [cp & 0xff, (cp >>> 8) & 0xff, (cp >>> 16) & 0xff]) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return 300 + ((hash >>> 0) % 150) * 10;
}

/** Number of Unicode code points that count as characters of speech text. */
export function fakeSpeechChars(text) {
  return Array.from(String(text)).length;
}

/** Length in milliseconds of the fake synthesizer's tone: 60 ms per character. */
export function fakeSpeechDurationMs(text) {
  return fakeSpeechChars(text) * SPEECH_MS_PER_CHAR;
}

/** Number of 16-bit mono samples the fake synthesizer returns for text. */
export function fakeSpeechSamples(text, sampleRate = SPEECH_SAMPLE_RATE) {
  return Math.round((sampleRate * fakeSpeechDurationMs(text)) / 1000);
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    if (!(ms > 0)) return resolve(true);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const CORS = { 'Access-Control-Allow-Origin': '*' };

function sendJson(res, status, value, headers = {}) {
  if (res.destroyed || res.writableEnded) return false;
  const body = Buffer.from(JSON.stringify(value));
  if (!res.headersSent) {
    res.writeHead(status, {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      ...headers,
    });
  }
  res.end(body);
  return true;
}

function sendText(res, status, text, contentType) {
  if (res.destroyed || res.writableEnded) return false;
  const body = Buffer.from(text);
  if (!res.headersSent) {
    res.writeHead(status, { ...CORS, 'Content-Type': contentType, 'Content-Length': body.length });
  }
  res.end(body);
  return true;
}

function normalizeError(error) {
  if (error === undefined || error === null || error === false) return null;
  if (typeof error === 'number') return { status: error, message: `fake error ${error}`, type: 'server_error' };
  if (typeof error === 'string') return { status: 500, message: error, type: 'server_error' };
  return {
    status: error.status ?? 500,
    message: error.message ?? 'fake error',
    type: error.type ?? 'server_error',
    code: error.code ?? null,
    param: error.param ?? null,
  };
}

function errorPayload(error) {
  return { error: { message: error.message, type: error.type, param: error.param ?? null, code: error.code ?? null } };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        fail(Object.assign(new Error('request body too large'), { status: 413 }));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => fail(Object.assign(new Error('client went away'), { cancelled: true })));
    req.on('error', (err) => fail(err));
  });
}

function parseMultipart(bytes, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let pos = bytes.indexOf(delimiter);
  while (pos !== -1) {
    let start = pos + delimiter.length;
    if (bytes[start] === 0x2d && bytes[start + 1] === 0x2d) break;
    if (bytes[start] === 0x0d && bytes[start + 1] === 0x0a) start += 2;
    const next = bytes.indexOf(delimiter, start);
    if (next === -1) break;
    let end = next;
    if (bytes[end - 2] === 0x0d && bytes[end - 1] === 0x0a) end -= 2;
    const part = bytes.subarray(start, end);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const heads = part.toString('utf8', 0, headerEnd);
      const data = part.subarray(headerEnd + 4);
      const disposition = heads.split('\r\n').find((line) => /^content-disposition:/i.test(line)) ?? '';
      const name = /name="([^"]*)"/i.exec(disposition)?.[1] ?? '';
      const filename = /filename="([^"]*)"/i.exec(disposition)?.[1];
      const typeLine = heads.split('\r\n').find((line) => /^content-type:/i.test(line)) ?? '';
      parts.push({ name, filename, contentType: typeLine.replace(/^content-type:\s*/i, ''), data });
    }
    pos = next;
  }
  return parts;
}

function splitCodePoints(text, size) {
  const chars = Array.from(text);
  const pieces = [];
  for (let i = 0; i < chars.length; i += size) pieces.push(chars.slice(i, i + size).join(''));
  return pieces;
}

function normalizeToolCalls(list, prefix) {
  return (list ?? []).map((call, index) => {
    const fn = call.function ?? call;
    const args = fn.arguments ?? call.arguments ?? {};
    return {
      id: call.id ?? `${prefix}_call_${index + 1}`,
      name: fn.name ?? call.name ?? '',
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
    };
  });
}

/**
 * Start the fake OpenAI server. `chat`, `transcriptions` and `speech` are queues
 * of script entries (objects or functions) consumed one per request; push to
 * `fake.chat`, `fake.transcriptions`, `fake.speech` while the server runs.
 */
export async function startFakeAi(options = {}) {
  const chat = Array.isArray(options.chat) ? options.chat : [];
  const transcriptions = Array.isArray(options.transcriptions) ? options.transcriptions : [];
  const speech = Array.isArray(options.speech) ? options.speech : [];
  const speechDelayMsPerChar = options.speechDelayMsPerChar ?? 0;
  const speechChunkMs = options.speechChunkMs ?? 20;

  const requests = [];
  const chatRecords = [];
  const transcriptionRecords = [];
  const speechRecords = [];
  const bookRecords = [];
  const books = [];
  const sockets = new Set();
  let chatCount = 0;
  let bookCount = 0;
  let closing = null;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent && !res.destroyed) sendJson(res, 500, errorPayload({ message: String(err?.message ?? err), type: 'server_error' }));
      else if (!res.destroyed) res.destroy();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const record = {
      index: requests.length,
      kind: 'other',
      method: req.method,
      path: url.pathname,
      url: req.url,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      receivedAt: Date.now(),
      rawBody: null,
      json: undefined,
      fields: undefined,
      file: undefined,
      speech: undefined,
      book: undefined,
      status: null,
      finished: false,
      cancelled: false,
      finishedAt: null,
      _cancelWaiters: [],
    };
    requests.push(record);
    const abort = new AbortController();
    res.on('finish', () => {
      record.finished = true;
      record.finishedAt = Date.now();
    });
    res.on('close', () => {
      if (!record.finished) {
        record.cancelled = true;
        record.cancelledAt = Date.now();
        if (!abort.signal.aborted) abort.abort();
        for (const wake of record._cancelWaiters.splice(0)) wake();
      }
    });
    const ctxBase = {
      req,
      res,
      record,
      signal: abort.signal,
      aborted: () => abort.signal.aborted || res.destroyed,
      sleep: (ms) => sleep(ms, abort.signal),
      send: (data) => {
        if (res.destroyed || res.writableEnded) return false;
        res.write(data);
        return true;
      },
      sse: (payload) => {
        if (res.destroyed || res.writableEnded) return false;
        res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`);
        return true;
      },
      json: (status, value) => {
        record.status = status;
        return sendJson(res, status, value);
      },
      openSse: () => {
        if (res.headersSent || res.destroyed) return;
        res.writeHead(200, {
          ...CORS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        record.status = 200;
      },
      end: () => {
        if (!res.writableEnded) res.end();
      },
      destroy: () => {
        if (!res.destroyed) res.destroy();
      },
    };

    if (req.method === 'OPTIONS') {
      record.kind = 'options';
      record.status = 204;
      res.writeHead(204, {
        ...CORS,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Content-Length': '0',
      });
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      record.kind = 'chat';
      chatRecords.push(record);
      await handleChat(req, res, record, ctxBase);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/audio/transcriptions') {
      record.kind = 'transcription';
      transcriptionRecords.push(record);
      await handleTranscription(req, res, record, ctxBase);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/audio/speech') {
      record.kind = 'speech';
      speechRecords.push(record);
      await handleSpeech(req, res, record, ctxBase);
      return;
    }
    if (url.pathname === '/book') {
      record.kind = 'book';
      bookRecords.push(record);
      await handleBook(req, res, record);
      return;
    }
    record.status = 404;
    sendJson(res, 404, errorPayload({ message: `fake_ai has no ${req.method} ${url.pathname}`, type: 'invalid_request_error' }));
  }

  async function readJsonBody(req, record, res) {
    const raw = await readBody(req);
    record.rawBody = raw;
    const text = raw.toString('utf8');
    try {
      record.json = text.trim() ? JSON.parse(text) : {};
      return record.json;
    } catch {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: 'request body is not valid JSON', type: 'invalid_request_error' }));
      return null;
    }
  }

  async function handleChat(req, res, record, ctx) {
    let body;
    try {
      body = await readJsonBody(req, record, res);
    } catch (err) {
      if (err.cancelled) return;
      record.status = err.status ?? 400;
      sendJson(res, record.status, errorPayload({ message: err.message, type: 'invalid_request_error' }));
      return;
    }
    if (body === null) return;
    const chatCtx = { ...ctx, body, stream: body.stream === true, model: body.model };
    let entry = chat.shift();
    if (entry === undefined) {
      record.status = 500;
      sendJson(res, 500, errorPayload({ message: 'fake_ai: no chat reply scripted', type: 'server_error' }));
      return;
    }
    try {
      if (typeof entry === 'function') {
        const result = await entry(body, chatCtx);
        if (chatCtx.aborted()) return;
        if (result === undefined) return;
        entry = result;
      }
      await runChatEntry(entry, chatCtx, record, res);
    } catch (err) {
      if (chatCtx.aborted()) return;
      record.status = 500;
      if (!res.headersSent) sendJson(res, 500, errorPayload({ message: String(err?.message ?? err), type: 'server_error' }));
      else if (!res.destroyed) res.destroy();
    }
  }

  async function runChatEntry(entry, ctx, record, res) {
    const spec = typeof entry === 'string' ? { content: entry } : entry ?? {};
    const delayMs = spec.delayMs ?? 0;
    if (delayMs > 0 && !(await ctx.sleep(delayMs))) return;
    if (ctx.aborted()) return;
    const error = normalizeError(spec.error);
    if (error) {
      record.status = error.status;
      sendJson(res, error.status, errorPayload(error));
      return;
    }
    const id = `chatcmpl-${++chatCount}`;
    const created = Math.floor(Date.now() / 1000);
    const model = ctx.body?.model ?? 'fake-model';
    const content = spec.content === undefined || spec.content === null ? '' : String(spec.content);
    const toolCalls = normalizeToolCalls(spec.toolCalls ?? spec.tool_calls, id);
    const finishReason = spec.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop');
    const fragmentSize = Math.max(1, spec.fragmentSize ?? 4);
    const chunkDelayMs = spec.chunkDelayMs ?? 0;
    const cut = spec.cut === true || typeof spec.cutAfter === 'number';
    const cutAfter = typeof spec.cutAfter === 'number' ? spec.cutAfter : spec.cut === true ? 1 : Infinity;
    const hang = spec.hang === true;
    const hangAfter = typeof spec.hangAfter === 'number' ? spec.hangAfter : undefined;

    if (!ctx.stream) {
      const message = { role: 'assistant', content: toolCalls.length > 0 && content === '' ? null : content };
      if (toolCalls.length > 0) {
        message.tool_calls = toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }));
      }
      const payload = {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [{ index: 0, message, finish_reason: finishReason }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      if (cut || hang) {
        const text = JSON.stringify(payload);
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
          record.status = 200;
        }
        if (!res.destroyed) res.write(text.slice(0, Math.max(1, Math.floor(text.length / 2))));
        if (cut) {
          await sleep(spec.cutDelayMs ?? 10, ctx.signal);
          if (!res.destroyed) res.destroy();
        }
        return;
      }
      record.status = 200;
      sendJson(res, 200, payload);
      return;
    }

    ctx.openSse();
    const events = [];
    const chunk = (delta, finish = null) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] });
    events.push(chunk({ role: 'assistant', content: '' }));
    for (const piece of splitCodePoints(content, fragmentSize)) events.push(chunk({ content: piece }));
    toolCalls.forEach((call, index) => {
      const argPieces = splitCodePoints(call.arguments, fragmentSize);
      if (argPieces.length === 0) {
        events.push(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: '' } }] }));
        return;
      }
      events.push(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: argPieces[0] } }] }));
      for (let p = 1; p < argPieces.length; p++) {
        events.push(chunk({ tool_calls: [{ index, function: { arguments: argPieces[p] } }] }));
      }
    });
    events.push(chunk({}, finishReason));

    let limit;
    if (cut) limit = Math.min(cutAfter, events.length);
    else if (hang) limit = hangAfter === undefined ? events.length - 1 : Math.min(hangAfter, events.length - 1);
    else limit = events.length;

    for (let i = 0; i < limit; i++) {
      if (ctx.aborted() || res.destroyed) return;
      ctx.sse(events[i]);
      if (chunkDelayMs > 0 && i + 1 < limit) {
        if (!(await ctx.sleep(chunkDelayMs))) return;
      }
    }
    if (cut) {
      // Let the written chunks reach the client, then reset the connection.
      await ctx.sleep(spec.cutDelayMs ?? 10);
      if (!res.destroyed) res.destroy();
      return;
    }
    if (hang) return;
    if (ctx.aborted() || res.destroyed) return;
    ctx.sse('[DONE]');
    ctx.end();
  }

  async function handleTranscription(req, res, record, ctx) {
    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      if (err.cancelled) return;
      record.status = err.status ?? 400;
      sendJson(res, record.status, errorPayload({ message: err.message, type: 'invalid_request_error' }));
      return;
    }
    record.rawBody = raw;
    const contentType = req.headers['content-type'] ?? '';
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    if (!/multipart\/form-data/i.test(contentType) || !boundary) {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: 'expected multipart/form-data with a file part', type: 'invalid_request_error' }));
      return;
    }
    const parts = parseMultipart(raw, (boundary[1] ?? boundary[2]).trim());
    const fields = {};
    let file = null;
    for (const part of parts) {
      if (part.filename !== undefined || part.name === 'file') {
        if (!file && (part.name === 'file' || part.filename !== undefined)) file = part;
      } else {
        fields[part.name] = part.data.toString('utf8');
      }
    }
    record.fields = fields;
    if (!file) {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: 'multipart body has no file part', type: 'invalid_request_error' }));
      return;
    }
    let wav;
    try {
      wav = decodeWav(file.data);
    } catch (err) {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: `invalid WAV upload: ${err.message}`, type: 'invalid_request_error' }));
      return;
    }
    const info = {
      filename: file.filename ?? '',
      partName: file.name,
      bytes: file.data.length,
      sampleRate: wav.sampleRate,
      channels: wav.channels,
      bitsPerSample: wav.bitsPerSample,
      samples: wav.samples.length,
      durationMs: (wav.samples.length / wav.sampleRate) * 1000,
      audio: wav.samples,
      fields,
    };
    record.file = info;
    const txCtx = { ...ctx, body: fields, info, stream: false, model: fields.model };
    let entry = transcriptions.shift();
    if (entry === undefined) {
      record.status = 500;
      sendJson(res, 500, errorPayload({ message: 'fake_ai: no transcription scripted', type: 'server_error' }));
      return;
    }
    try {
      if (typeof entry === 'function') {
        const result = await entry(info, txCtx);
        if (txCtx.aborted()) return;
        if (result === undefined) return;
        entry = result;
      }
      const spec = typeof entry === 'string' ? { text: entry } : entry ?? {};
      if (spec.delayMs > 0 && !(await txCtx.sleep(spec.delayMs))) return;
      if (txCtx.aborted()) return;
      const error = normalizeError(spec.error);
      if (error) {
        record.status = error.status;
        sendJson(res, error.status, errorPayload(error));
        return;
      }
      const text = spec.text === undefined || spec.text === null ? '' : String(spec.text);
      record.transcript = text;
      const format = fields.response_format ?? 'json';
      if (format === 'text') {
        record.status = 200;
        sendText(res, 200, text, 'text/plain; charset=utf-8');
      } else if (format === 'verbose_json') {
        record.status = 200;
        sendJson(res, 200, { task: 'transcribe', language: fields.language ?? 'en', duration: info.durationMs / 1000, text });
      } else {
        record.status = 200;
        sendJson(res, 200, { text });
      }
    } catch (err) {
      if (txCtx.aborted()) return;
      record.status = 500;
      if (!res.headersSent) sendJson(res, 500, errorPayload({ message: String(err?.message ?? err), type: 'server_error' }));
      else if (!res.destroyed) res.destroy();
    }
  }

  async function handleSpeech(req, res, record, ctx) {
    let body;
    try {
      body = await readJsonBody(req, record, res);
    } catch (err) {
      if (err.cancelled) return;
      record.status = err.status ?? 400;
      sendJson(res, record.status, errorPayload({ message: err.message, type: 'invalid_request_error' }));
      return;
    }
    if (body === null) return;
    if (typeof body.input !== 'string') {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: 'input must be a string', type: 'invalid_request_error' }));
      return;
    }
    const format = body.response_format ?? 'wav';
    if (format !== 'pcm' && format !== 'wav') {
      record.status = 400;
      sendJson(res, 400, errorPayload({ message: `fake_ai only speaks pcm or wav, not ${format}`, type: 'invalid_request_error' }));
      return;
    }
    const text = body.input;
    const chars = fakeSpeechChars(text);
    const frequency = fakeSpeechFrequency(text);
    const samples = fakeSpeechSamples(text, SPEECH_SAMPLE_RATE);
    const info = { text, chars, samples, sampleRate: SPEECH_SAMPLE_RATE, frequency, durationMs: chars * SPEECH_MS_PER_CHAR, format, body };
    record.speech = { text, chars, samples, sampleRate: SPEECH_SAMPLE_RATE, frequency, durationMs: chars * SPEECH_MS_PER_CHAR, format };
    const speechCtx = { ...ctx, body, info, stream: false, model: body.model, text, chars, frequency };
    let entry = speech.shift();
    try {
      if (typeof entry === 'function') {
        const result = await entry(info, speechCtx);
        if (speechCtx.aborted()) return;
        if (result === undefined) return;
        entry = result;
      }
    } catch (err) {
      if (speechCtx.aborted()) return;
      record.status = 500;
      if (!res.headersSent) sendJson(res, 500, errorPayload({ message: String(err?.message ?? err), type: 'server_error' }));
      return;
    }
    const spec = entry && typeof entry === 'object' ? entry : {};
    if (spec.delayMs > 0 && !(await speechCtx.sleep(spec.delayMs))) return;
    if (speechCtx.aborted()) return;
    const error = normalizeError(spec.error);
    if (error) {
      record.status = error.status;
      sendJson(res, error.status, errorPayload(error));
      return;
    }
    const audio = tone(frequency, chars * SPEECH_MS_PER_CHAR, { sampleRate: SPEECH_SAMPLE_RATE, amplitude: 0.5, fadeMs: 5 });
    const encoded = format === 'wav' ? encodeWav(audio, { sampleRate: SPEECH_SAMPLE_RATE }) : encodePcm16(audio);
    const delayPerChar = spec.delayMsPerChar ?? speechDelayMsPerChar;
    const totalDelay = Math.max(0, delayPerChar * chars);
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(200, {
        ...CORS,
        'Content-Type': format === 'wav' ? 'audio/wav' : 'audio/pcm',
        'Content-Length': encoded.length,
        'Cache-Control': 'no-store',
      });
      record.status = 200;
    }
    if (totalDelay <= 0) {
      if (!res.destroyed) res.end(encoded);
      return;
    }
    const bytesPerChunk = Math.max(2, Math.round((SPEECH_SAMPLE_RATE * speechChunkMs) / 1000) * 2);
    const chunkCount = Math.max(1, Math.ceil(encoded.length / bytesPerChunk));
    const perChunkDelay = totalDelay / chunkCount;
    for (let offset = 0; offset < encoded.length; offset += bytesPerChunk) {
      if (speechCtx.aborted() || res.destroyed) return;
      res.write(encoded.subarray(offset, offset + bytesPerChunk));
      if (offset + bytesPerChunk < encoded.length) {
        if (!(await speechCtx.sleep(perChunkDelay))) return;
      }
    }
    if (!res.destroyed) res.end();
  }

  async function handleBook(req, res, record) {
    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      if (err.cancelled) return;
      record.status = err.status ?? 400;
      sendJson(res, record.status, errorPayload({ message: err.message, type: 'invalid_request_error' }));
      return;
    }
    const text = raw.toString('utf8');
    record.rawBody = raw;
    let parsed;
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    record.json = parsed;
    const book = {
      id: ++bookCount,
      method: req.method,
      path: record.path,
      query: record.query,
      headers: req.headers,
      raw: text,
      json: parsed,
      receivedAt: record.receivedAt,
    };
    record.book = book;
    books.push(book);
    record.status = 200;
    sendJson(res, 200, { ok: true, id: book.id, booking: { id: book.id } });
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;

  const fake = {
    url,
    port,
    host: '127.0.0.1',
    requests,
    chatRequests: chatRecords,
    transcriptionRequests: transcriptionRecords,
    speechRequests: speechRecords,
    bookRequests: bookRecords,
    books,
    chat,
    transcriptions,
    speech,
    options,
    /** Wait until the request at `requests[index]` was cancelled by its client. */
    waitForCancel(indexOrRecord, timeoutMs = 3000) {
      const record = typeof indexOrRecord === 'number' ? requests[indexOrRecord] : indexOrRecord;
      if (!record) return Promise.reject(new Error(`fake_ai: no request at index ${indexOrRecord}`));
      if (record.cancelled) return Promise.resolve(record);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const at = record._cancelWaiters.indexOf(onCancel);
          if (at !== -1) record._cancelWaiters.splice(at, 1);
          reject(new Error(`fake_ai: request ${record.index} ${record.method} ${record.path} was not cancelled within ${timeoutMs} ms`));
        }, timeoutMs);
        const onCancel = () => {
          clearTimeout(timer);
          resolve(record);
        };
        record._cancelWaiters.push(onCancel);
      });
    },
    /** Destroy open connections, including never-ending streams, and stop listening. */
    close() {
      if (closing) return closing;
      closing = new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        for (const socket of sockets) socket.destroy();
      });
      return closing;
    },
  };
  return fake;
}
