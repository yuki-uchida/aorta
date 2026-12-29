// Shared plumbing for the parrot and studio end-to-end tests: build and start
// the apps, a small WebSocket client, and real-time PCM streaming helpers.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { decodePcm16, encodePcm16, rms, strongestFrequency } from './audio.mjs';
import { startUrlServer } from './server.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FRAME_SAMPLES = 320;
const FRAME_MS = 20;
const FRAME_BYTES = FRAME_SAMPLES * 2;

const APP_SPECS = {
  parrot: { entry: 'parrot.main', exe: 'parrot.exe', env: 'PARROT_EXE' },
  studio: { entry: 'studio_app.main', exe: 'studio.exe', env: 'STUDIO_EXE' },
  rtc_echo: { entry: 'rtc_echo.main', exe: 'rtc_echo.exe', env: 'RTC_ECHO_EXE' },
  rtc_call: { entry: 'rtc_call.main', exe: 'rtc_call.exe', env: 'RTC_CALL_EXE' },
  turn: { entry: 'turn.main', exe: 'turn.exe', env: 'TURN_EXE' },
  opus_decode: { entry: 'opus_decode.main', exe: 'opus_decode.exe', env: 'OPUS_DECODE_EXE' },
};
const built = new Map();
const buildDirs = [];
let buildDirHook = false;

function findBlood() {
  if (process.env.BLOOD) return process.env.BLOOD;
  const installed = path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Blood/bin/blood.exe');
  if (process.platform === 'win32' && fs.existsSync(installed)) return installed;
  return 'blood';
}

function rememberBuildDir(dir) {
  buildDirs.push(dir);
  if (buildDirHook) return;
  buildDirHook = true;
  process.on('exit', () => {
    for (const item of buildDirs) {
      try {
        fs.rmSync(item, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // Temp cleanup is best effort.
      }
    }
  });
}

/**
 * Run `work` while no other test process does. `node --test` runs the test files
 * side by side, and of two `blood build` at once the newer one stops the older.
 */
export function oneAtATime(work) {
  const lock = path.join(os.tmpdir(), 'blood-e2e-build.lock');
  const giveUpAt = Date.now() + 120_000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST' && err.code !== 'EPERM') throw err;
      if (Date.now() > giveUpAt) throw new Error(`waited 2 minutes for another build; if none runs, delete ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return work();
  } finally {
    fs.rmdirSync(lock);
  }
}

/**
 * Moves a program that was just built to the place it had in earlier runs of this checkout. Windows' firewall knows
 * programs by their path and would ask about a new one each time. While another test runs an older build there, it
 * stays where it is.
 */
function toUsualPlace(exe) {
  const checkout = crypto.createHash('sha256').update(REPO_ROOT).digest('hex').slice(0, 8);
  const usual = path.join(os.tmpdir(), 'blood-e2e-programs', checkout, path.basename(exe));
  try {
    if (!fs.existsSync(usual) || !fs.readFileSync(usual).equals(fs.readFileSync(exe))) {
      fs.mkdirSync(path.dirname(usual), { recursive: true });
      fs.copyFileSync(exe, usual);
    }
    return usual;
  } catch {
    return exe;
  }
}

/**
 * Build a program of APP_SPECS and return the executable path. Its variable,
 * such as PARROT_EXE, skips the build.
 */
export function buildApp(name) {
  const spec = APP_SPECS[name];
  if (!spec) throw new Error(`buildApp: unknown app ${JSON.stringify(name)}`);
  const override = process.env[spec.env];
  if (override) {
    const exe = path.resolve(override);
    if (!fs.existsSync(exe)) throw new Error(`${spec.env} points to ${exe}, which does not exist`);
    return exe;
  }
  const cached = built.get(spec.entry);
  if (cached && fs.existsSync(cached)) return cached;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-build-'));
  rememberBuildDir(dir);
  const exe = path.join(dir, spec.exe);
  const blood = findBlood();
  let place = exe;
  const result = oneAtATime(() => {
    const ended = spawnSync(blood, ['build', spec.entry, '-o', exe], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 100_000,
      windowsHide: true,
    });
    if (ended.status === 0 && fs.existsSync(exe)) place = toUsualPlace(exe);
    return ended;
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error || result.status !== 0 || !fs.existsSync(exe)) {
    throw new Error(
      `blood build ${spec.entry} -o ${exe} failed (${result.error?.message ?? `exit ${result.status}`}) from ${REPO_ROOT}\n${output.slice(-6000) || '(no output)'}`,
    );
  }
  built.set(spec.entry, place);
  return place;
}

/** Start apps/parrot with `--port 0`; returns the server handle plus wsUrl. */
export async function startParrot(options = {}) {
  const exe = buildApp('parrot');
  const app = await startUrlServer(exe, ['--port', '0'], {
    name: 'parrot',
    timeoutMs: 20_000,
    ...options,
  });
  app.wsUrl = `${app.url.replace(/^http/, 'ws')}talk`;
  return app;
}

/** Start tools/e2e/rtc_echo, which answers posted offers and sends audio and messages back. `words` are those of tools/e2e/ways. */
export async function startEcho(...words) {
  return startUrlServer(buildApp('rtc_echo'), words, { name: 'rtc_echo', timeoutMs: 20_000 });
}

/**
 * Start apps/studio with `--port 0 --flows DIR` and optional AI settings.
 * `aiUrl` is the OpenAI-compatible base URL, usually `${fake.url}/v1`.
 */
export async function startStudio(options = {}) {
  const {
    flowsDir,
    aiUrl,
    sttUrl,
    ttsUrl,
    model = 'test-model',
    sttModel = 'whisper-1',
    ttsModel = 'tts-1',
    voice = 'alloy',
    language,
    ttsRate,
    address,
    tcpPort,
    apiKey,
    env = {},
    timeoutMs = 20_000,
    ...serverOptions
  } = options;
  if (!flowsDir) throw new TypeError('startStudio needs options.flowsDir');
  const exe = buildApp('studio');
  const args = ['--port', '0', '--flows', flowsDir];
  if (aiUrl) args.push('--ai', aiUrl);
  if (sttUrl) args.push('--stt', sttUrl);
  if (ttsUrl) args.push('--tts', ttsUrl);
  if (aiUrl) {
    args.push('--model', model, '--stt-model', sttModel, '--tts-model', ttsModel, '--voice', voice);
  }
  if (language) args.push('--language', language);
  if (ttsRate) args.push('--tts-rate', String(ttsRate));
  if (address) args.push('--address', address);
  if (tcpPort !== undefined) args.push('--tcp-port', String(tcpPort));
  const mergedEnv = { ...env };
  if (apiKey !== undefined) mergedEnv.STUDIO_AI_KEY = apiKey;
  const app = await startUrlServer(exe, args, {
    name: 'studio',
    timeoutMs,
    env: mergedEnv,
    ...serverOptions,
  });
  app.wsUrl = `${app.url.replace(/^http/, 'ws')}api/talk`;
  return app;
}

/** Run a test body with an app handle; prints the app's output when it fails. */
export async function withApp(start, body) {
  const app = await start();
  try {
    return await body(app);
  } catch (err) {
    console.error(`\n----- ${app.name} output on failure -----\n${app.output}\n----- end ${app.name} output -----`);
    throw err;
  } finally {
    try {
      await app.stop();
    } catch (stopErr) {
      console.error(`stopping ${app.name} failed: ${stopErr.message}`);
    }
  }
}

/** Poll a check until it returns truthy, with a timeout that says what it saw. */
export async function waitUntil(check, { timeoutMs = 5000, intervalMs = 25, description = 'condition' } = {}) {
  const deadline = performance.now() + timeoutMs;
  let lastError = null;
  let lastValue;
  for (;;) {
    try {
      lastValue = await check();
      if (lastValue) return lastValue;
    } catch (err) {
      lastError = err;
    }
    if (performance.now() >= deadline) {
      throw new Error(
        `waiting for ${description} timed out after ${timeoutMs} ms; last value ${JSON.stringify(lastValue)}${lastError ? `; last error: ${lastError.message}` : ''}`,
      );
    }
    await delay(intervalMs);
  }
}

function summarizeMessages(messages, fromSeq = 0, limit = 10) {
  const recent = messages.slice(fromSeq).slice(-limit);
  if (recent.length === 0) return 'no messages';
  return recent
    .map((msg) => (msg.kind === 'text' ? `text ${msg.text.slice(0, 200)}` : `binary ${msg.data.length} bytes rms=${msg.rms.toFixed(4)}`))
    .join(' | ');
}

class WsClient {
  constructor(ws, url) {
    this.ws = ws;
    this.url = url;
    this.messages = [];
    this.closed = null;
    this._waiters = new Set();
    ws.addEventListener('message', (event) => {
      const at = performance.now();
      let msg;
      if (typeof event.data === 'string') {
        let json = null;
        try {
          json = JSON.parse(event.data);
        } catch {
          json = null;
        }
        msg = { kind: 'text', text: event.data, json, at, seq: this.messages.length };
      } else {
        const data = Buffer.from(event.data);
        msg = { kind: 'binary', data, at, seq: this.messages.length, rms: data.length % 2 === 0 ? rms(decodePcm16(data)) : 0 };
      }
      this.messages.push(msg);
      this._wake();
    });
    ws.addEventListener('close', (event) => {
      this.closed = { code: event.code, reason: event.reason, wasClean: event.wasClean, at: performance.now() };
      this._wake();
    });
    ws.addEventListener('error', () => {
      // A close event follows and tells the tests what happened.
    });
  }

  _wake() {
    for (const check of [...this._waiters]) check();
  }

  get open() {
    return this.closed === null;
  }

  get nextSeq() {
    return this.messages.length;
  }

  describe(fromSeq = 0, limit = 10) {
    const closed = this.closed
      ? `connection closed code=${this.closed.code} reason=${JSON.stringify(this.closed.reason)} wasClean=${this.closed.wasClean}`
      : 'connection open';
    return `${this.url}; ${closed}; saw: ${summarizeMessages(this.messages, fromSeq, limit)}`;
  }

  send(data, label = 'data') {
    if (this.closed) throw new Error(`cannot send ${label}: ${this.describe()}`);
    this.ws.send(data);
  }

  sendJson(value) {
    this.send(JSON.stringify(value), 'JSON');
  }

  binaryMessages(fromSeq = 0) {
    return this.messages.filter((msg) => msg.seq >= fromSeq && msg.kind === 'binary');
  }

  waitFor(predicate, { timeoutMs = 5000, description = 'a message', fromSeq = 0 } = {}) {
    const find = () => this.messages.find((msg, index) => index >= fromSeq && predicate(msg, index));
    const existing = find();
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        clearTimeout(timer);
        this._waiters.delete(check);
      };
      const check = () => {
        const found = find();
        if (found) {
          cleanup();
          resolve(found);
          return;
        }
        if (this.closed) {
          cleanup();
          reject(new Error(`waiting for ${description}: ${this.describe(fromSeq)}`));
        }
      };
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`waiting for ${description} timed out after ${timeoutMs} ms; ${this.describe(fromSeq)}`));
      }, timeoutMs);
      this._waiters.add(check);
    });
  }

  waitForText(predicate, options = {}) {
    return this.waitFor((msg) => msg.kind === 'text' && msg.json !== null && predicate(msg.json, msg), options);
  }

  waitForTextType(type, options = {}) {
    return this.waitForText((json) => json.type === type, { description: `a message with type ${JSON.stringify(type)}`, ...options });
  }

  waitClosed(timeoutMs = 3000, description = 'the connection to close') {
    if (this.closed) return Promise.resolve(this.closed);
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        clearTimeout(timer);
        this._waiters.delete(check);
      };
      const check = () => {
        if (this.closed) {
          cleanup();
          resolve(this.closed);
        }
      };
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`waiting for ${description} timed out after ${timeoutMs} ms; ${this.describe()}`));
      }, timeoutMs);
      this._waiters.add(check);
    });
  }

  async close({ timeoutMs = 1500 } = {}) {
    if (this.closed) return this.closed;
    try {
      this.ws.close();
    } catch {
      // The close event below still reports the state.
    }
    return this.waitClosed(timeoutMs, 'this WebSocket to close');
  }
}

/** Open a WebSocket with Node's built-in client and wrap it for tests. */
export function openWebSocket(url, { timeoutMs = 5000, label = 'WebSocket' } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    };
    const finish = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        try {
          ws.close();
        } catch {
          // Not open.
        }
        reject(err);
      } else {
        resolve(new WsClient(ws, url));
      }
    };
    const onOpen = () => finish(null);
    const onError = () => finish(new Error(`waiting for ${label} ${url} to open: the WebSocket reported an error (origin missing in Node clients)`));
    const onClose = (event) => finish(new Error(`waiting for ${label} ${url} to open: connection closed code=${event.code} reason=${JSON.stringify(event.reason)}`));
    const timer = setTimeout(() => finish(new Error(`waiting for ${label} ${url} to open timed out after ${timeoutMs} ms`)), timeoutMs);
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);
  });
}

/**
 * Raw WebSocket handshake so tests can set Host and Origin and read 403/404/503
 * statuses that the built-in WebSocket hides. On 101 the caller owns `socket`.
 */
export function wsUpgrade(port, requestPath, { host = '127.0.0.1', headers = {}, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host,
      port,
      path: requestPath,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        ...headers,
      },
    });
    let settled = false;
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish(new Error(`raw WebSocket handshake to ws://${host}:${port}${requestPath} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    req.on('upgrade', (res, socket, head) => {
      socket.on('error', () => {});
      finish(null, { upgraded: true, status: res.statusCode, headers: res.headers, socket, head });
    });
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => finish(null, { upgraded: false, status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', (err) => finish(err));
    });
    req.on('error', (err) => finish(new Error(`raw WebSocket handshake to ws://${host}:${port}${requestPath} failed: ${err.message}`)));
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Play float samples to the server as 20 ms PCM16 binary frames in real time.
 * Returns each sent frame's wall time so tests can check the answer's timing.
 */
export async function streamSamples(client, samples, { sampleRate = 16000, frameMs = FRAME_MS, intervalMs = FRAME_MS, signal } = {}) {
  if (sampleRate !== 16000) throw new Error(`streamSamples writes 16 kHz PCM, got ${sampleRate}`);
  const totalFrames = Math.ceil(samples.length / FRAME_SAMPLES);
  const startedAt = performance.now();
  const frames = [];
  for (let index = 0; index < totalFrames; index++) {
    if (signal?.aborted) break;
    const due = startedAt + index * intervalMs;
    const wait = due - performance.now();
    if (wait > 0) {
      if (signal) {
        const aborted = await Promise.race([delay(wait).then(() => false), new Promise((resolve) => signal.addEventListener('abort', () => resolve(true), { once: true }))]);
        if (aborted) break;
      } else {
        await delay(wait);
      }
    }
    if (signal?.aborted) break;
    const frame = new Float32Array(FRAME_SAMPLES);
    frame.set(samples.subarray(index * FRAME_SAMPLES, Math.min(samples.length, (index + 1) * FRAME_SAMPLES)));
    let hasSound = false;
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      if (Math.abs(frame[i]) > 0.002) {
        hasSound = true;
        break;
      }
    }
    const at = performance.now();
    client.send(encodePcm16(frame), `audio frame ${index}`);
    frames.push({ index, at, hasSound });
  }
  return {
    startedAt,
    endedAt: frames.length ? frames[frames.length - 1].at + intervalMs : startedAt,
    durationMs: frames.length * frameMs,
    frames,
  };
}

/** Send 20 ms silence frames in real time until predicate() is true or maxMs passes. */
export async function sendSilenceUntil(client, predicate = () => false, { maxMs = 3000, intervalMs = FRAME_MS, signal } = {}) {
  const startedAt = performance.now();
  const silence = Buffer.alloc(FRAME_BYTES);
  const frames = [];
  let index = 0;
  while (index * intervalMs < maxMs) {
    if (predicate()) return { met: true, startedAt, frames, endedAt: performance.now() };
    if (signal?.aborted) return { met: false, aborted: true, startedAt, frames, endedAt: performance.now() };
    const due = startedAt + index * intervalMs;
    const wait = due - performance.now();
    if (wait > 0) await delay(wait);
    if (predicate()) return { met: true, startedAt, frames, endedAt: performance.now() };
    if (signal?.aborted) return { met: false, aborted: true, startedAt, frames, endedAt: performance.now() };
    const at = performance.now();
    client.send(silence, `silence frame ${index}`);
    frames.push({ index, at, hasSound: false });
    index++;
  }
  return { met: predicate(), startedAt, frames, endedAt: performance.now() };
}

/**
 * Collect the next answer (binary 640-byte frames) from `client` after `fromSeq`.
 * Ends when the answer has gone quiet for quietMs, adding any frames that arrive
 * while collecting. Trailing silent frames are not counted in durationMs.
 */
export async function collectAnswer(
  client,
  { fromSeq = 0, voicedRms = 0.01, quietMs = 350, timeoutMs = 7000, description = 'an answer (sound frames)' } = {},
) {
  const started = performance.now();
  let next = 0;
  const frames = [];
  let lastVoicedIndex = -1;
  let lastFrameAt = null;
  for (;;) {
    while (next < client.messages.length) {
      const msg = client.messages[next++];
      if (msg.seq < fromSeq || msg.kind !== 'binary') continue;
      if (msg.data.length !== FRAME_BYTES) {
        throw new Error(`collecting ${description}: expected ${FRAME_BYTES}-byte audio frames, got ${msg.data.length} bytes at seq ${msg.seq}; ${client.describe(fromSeq)}`);
      }
      const samples = decodePcm16(msg.data);
      const voiced = msg.rms >= voicedRms;
      frames.push({ ...msg, samples, voiced });
      lastFrameAt = msg.at;
      if (voiced) lastVoicedIndex = frames.length - 1;
    }
    if (lastVoicedIndex >= 0) {
      if ((frames.length - 1 - lastVoicedIndex) * FRAME_MS >= quietMs) break;
      if (lastFrameAt !== null && performance.now() - lastFrameAt >= quietMs) break;
    }
    if (client.closed && next >= client.messages.length) {
      if (lastVoicedIndex >= 0) break;
      throw new Error(`collecting ${description} on ${client.url}: connection closed before any sound; saw: ${summarizeMessages(client.messages, fromSeq)}`);
    }
    if (performance.now() - started >= timeoutMs) {
      const heard = frames.filter((f) => f.voiced);
      throw new Error(
        `collecting ${description} timed out after ${timeoutMs} ms; heard ${heard.length} voiced of ${frames.length} frames${heard.length ? `; strongest ${strongestFromFrames(heard).toFixed(1)} Hz` : ''}; ${client.describe(fromSeq)}`,
      );
    }
    await sleep(5);
  }
  const answerFrames = frames.slice(0, lastVoicedIndex + 1);
  const voicedFrames = answerFrames.filter((f) => f.voiced);
  const audio = new Float32Array(answerFrames.length * FRAME_SAMPLES);
  answerFrames.forEach((frame, index) => audio.set(frame.samples, index * FRAME_SAMPLES));
  const voicedSamples = new Float32Array(voicedFrames.length * FRAME_SAMPLES);
  voicedFrames.forEach((frame, index) => voicedSamples.set(frame.samples, index * FRAME_SAMPLES));
  return {
    frames: answerFrames,
    voicedFrames,
    audio,
    voicedSamples,
    durationMs: answerFrames.length * FRAME_MS,
    voicedDurationMs: voicedFrames.length * FRAME_MS,
    firstFrameAt: answerFrames[0]?.at ?? null,
    firstVoicedAt: voicedFrames[0]?.at ?? null,
    lastVoicedAt: voicedFrames.length ? voicedFrames[voicedFrames.length - 1].at + FRAME_MS : null,
    totalFrames: frames.length,
  };
}

/** Strongest frequency (Hz) of the concatenated voiced frames, at 16 kHz. */
export function strongestFromFrames(frames) {
  if (frames.length === 0) return null;
  const samples = new Float32Array(frames.length * FRAME_SAMPLES);
  frames.forEach((frame, index) => samples.set(frame.samples, index * FRAME_SAMPLES));
  return strongestFrequency(samples, { sampleRate: 16000 });
}
