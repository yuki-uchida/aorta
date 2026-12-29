// Launches a private headless Chrome/Edge, drives pages over the DevTools
// protocol with the built-in WebSocket and cleans up the whole browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const BROWSER_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

const active = new Set();
const TIMED_OUT = Symbol('timed out');
let hooksInstalled = false;

async function settledOrTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on('exit', () => {
    for (const state of active) {
      if (state.exitInfo === null && state.child.pid !== undefined) {
        try {
          state.child.kill();
        } catch {
          // Already gone.
        }
      }
      removeProfileSync(state.profileDir);
    }
  });
  process.on('SIGINT', () => stopAllAndExit(130));
  process.on('SIGTERM', () => stopAllAndExit(143));
}

async function stopAllAndExit(code) {
  await Promise.allSettled([...active].map((state) => closeState(state)));
  process.exit(code);
}

function removeProfileSync(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // A dying browser child may still hold a file; the profile lives in the temp folder.
  }
}

async function removeProfile(dir) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      if (!fs.existsSync(dir)) return;
    } catch {
      // Retry below.
    }
    await delay(100);
  }
}

function findBrowser(explicit) {
  const tries = [];
  if (explicit) tries.push(explicit);
  if (process.env.BROWSER) tries.push(process.env.BROWSER.replace(/^"|"$/g, ''));
  tries.push(...BROWSER_CANDIDATES);
  for (const candidate of tries) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Not a usable path.
    }
  }
  throw new Error(`no browser found; tried: ${tries.join(', ')}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function killTree(pid) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.once('error', () => resolve(false));
    killer.once('exit', (code) => resolve(code === 0));
  });
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
    ws.addEventListener('message', (event) => {
      this.onMessage(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error('DevTools connection closed'));
      this.pending.clear();
    });
    ws.addEventListener('error', () => {
      // The close event that follows rejects pending commands.
    });
  }

  onMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) {
        const err = new Error(`${waiter.method}: ${message.error.message}${message.error.data ? ` (${message.error.data})` : ''}`);
        err.code = message.error.code;
        err.data = message.error.data;
        waiter.reject(err);
      } else {
        waiter.resolve(message.result ?? {});
      }
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(message.method, message.params ?? {}, message.sessionId);
      } catch {
        // A listener must not break the protocol loop.
      }
    }
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error(`${method}: DevTools connection is closed`));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, method });
      const message = { id, method, params };
      if (sessionId) message.sessionId = sessionId;
      try {
        this.ws.send(JSON.stringify(message));
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

function valueText(remote) {
  if (!remote) return '';
  if ('value' in remote) return typeof remote.value === 'string' ? remote.value : JSON.stringify(remote.value);
  if ('unserializableValue' in remote) return remote.unserializableValue;
  return remote.description ?? remote.type ?? '';
}

function keyDescription(char) {
  if (char === '\n' || char === '\r') return { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' };
  if (char === '\t') return { key: 'Tab', code: 'Tab', keyCode: 9, text: char };
  if (char === '\b') return { key: 'Backspace', code: 'Backspace', keyCode: 8, text: '' };
  if (char === ' ') return { key: ' ', code: 'Space', keyCode: 32, text: ' ' };
  const upper = char.toUpperCase();
  if (/^[a-z]$/i.test(char)) return { key: char, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: char };
  if (/^[0-9]$/.test(char)) return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), text: char };
  const punctuation = {
    '-': ['Minus', 189],
    '=': ['Equal', 187],
    '[': ['BracketLeft', 219],
    ']': ['BracketRight', 221],
    '\\': ['Backslash', 220],
    ';': ['Semicolon', 186],
    "'": ['Quote', 222],
    ',': ['Comma', 188],
    '.': ['Period', 190],
    '/': ['Slash', 191],
    '`': ['Backquote', 192],
  };
  if (punctuation[char]) return { key: char, code: punctuation[char][0], keyCode: punctuation[char][1], text: char };
  return { key: char, code: '', keyCode: 0, text: char };
}

class Page {
  constructor(browser, state, targetId, sessionId) {
    this.browser = browser;
    this._state = state;
    this._cdp = state.cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.consoleErrors = [];
    this.failedRequests = [];
    this._requests = new Map();
    this._closed = false;
    this._off = this._cdp.onEvent((method, params, eventSession) => {
      if (eventSession !== this.sessionId) return;
      this._onEvent(method, params);
    });
  }

  _onEvent(method, params) {
    if (method === 'Runtime.consoleAPICalled') {
      if (params.type !== 'error' && params.type !== 'assert') return;
      const frame = params.stackTrace?.callFrames?.[0];
      this.consoleErrors.push({
        source: 'console',
        type: params.type,
        text: params.args.map(valueText).join(' '),
        url: frame?.url ?? '',
        line: frame?.lineNumber ?? null,
      });
    } else if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails ?? {};
      const exception = details.exception;
      this.consoleErrors.push({
        source: 'exception',
        type: 'uncaught',
        text: exception?.description ?? exception?.value ?? details.text ?? 'uncaught exception',
        url: details.url ?? '',
        line: details.lineNumber ?? null,
      });
    } else if (method === 'Log.entryAdded') {
      const entry = params.entry ?? {};
      if (entry.level !== 'error') return;
      this.consoleErrors.push({ source: 'log', type: 'browser', text: entry.text ?? '', url: entry.url ?? '' });
    } else if (method === 'Network.requestWillBeSent') {
      this._requests.set(params.requestId, params.request?.url ?? '');
    } else if (method === 'Network.loadingFailed') {
      this.failedRequests.push({
        source: 'network',
        type: params.canceled ? 'canceled' : 'failed',
        url: this._requests.get(params.requestId) ?? '',
        error: params.errorText ?? '',
        canceled: params.canceled === true,
      });
      this._requests.delete(params.requestId);
    } else if (method === 'Network.responseReceived') {
      const response = params.response ?? {};
      if (response.status >= 400) {
        this.failedRequests.push({
          source: 'network',
          type: 'http',
          url: response.url ?? this._requests.get(params.requestId) ?? '',
          error: `HTTP ${response.status} ${response.statusText ?? ''}`.trim(),
          status: response.status,
          canceled: false,
        });
      }
    }
  }

  _send(method, params = {}) {
    return this._cdp.send(method, params, this.sessionId);
  }

  async _withTimeout(promise, ms, what) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Navigate this page and resolve once the document is complete. */
  async goto(url, { timeoutMs = 15_000 } = {}) {
    const result = await this._send('Page.navigate', { url });
    if (result.errorText) throw new Error(`could not open ${url}: ${result.errorText}`);
    await this.waitFor('document.readyState === "complete"', { timeoutMs, description: `page ${url} to load` });
    return this;
  }

  /** Evaluate an expression (or call a function) in the page; promises are awaited. */
  async evaluate(expression, { timeoutMs = 10_000 } = {}) {
    const source = typeof expression === 'function' ? `(${expression.toString()})()` : String(expression);
    const response = await this._withTimeout(
      this._send('Runtime.evaluate', { expression: source, awaitPromise: true, returnByValue: true, userGesture: true }),
      timeoutMs,
      'evaluate',
    );
    if (response.exceptionDetails) {
      const details = response.exceptionDetails;
      const error = new Error(details.exception?.description ?? details.exception?.value ?? details.text ?? 'evaluation failed');
      error.exceptionDetails = details;
      throw error;
    }
    return response.result?.value;
  }

  /** Poll a page expression (or a Node predicate receiving this page) until truthy. */
  async waitFor(condition, { timeoutMs = 5000, intervalMs = 25, description } = {}) {
    const deadline = performance.now() + timeoutMs;
    let lastError = null;
    for (;;) {
      try {
        const value = typeof condition === 'function' ? await condition(this) : await this.evaluate(condition, { timeoutMs: Math.max(100, Math.ceil(deadline - performance.now())) });
        if (value) return value;
      } catch (err) {
        lastError = err;
      }
      if (performance.now() >= deadline) {
        const label = description ?? (typeof condition === 'string' ? condition : 'condition');
        const detail = lastError ? `; last error: ${lastError.message}` : '';
        throw new Error(`waitFor timed out after ${timeoutMs} ms: ${label}${detail}`);
      }
      await delay(intervalMs);
    }
  }

  /** Wait until a selector matches an element in the page. */
  async waitForSelector(selector, { timeoutMs = 5000, visible = true, intervalMs = 25 } = {}) {
    const sel = JSON.stringify(selector);
    const check = visible
      ? `(() => { const el = document.querySelector(${sel}); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`
      : `!!document.querySelector(${sel})`;
    await this.waitFor(check, { timeoutMs, intervalMs, description: `selector ${selector}${visible ? ' visible' : ''}` });
    return true;
  }

  async _centerOf(selector, timeoutMs) {
    await this.waitForSelector(selector, { timeoutMs });
    const center = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!center) throw new Error(`element ${selector} has no clickable box`);
    return center;
  }

  /** Click an element with real mouse events at its center. */
  async click(selector, { timeoutMs = 5000, button = 'left' } = {}) {
    const { x, y } = await this._centerOf(selector, timeoutMs);
    const buttons = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    await this._send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await this._send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount: 1 });
    await this._send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
  }

  /** Drag with the mouse from one element's center to another's. */
  async drag(fromSelector, toSelector, { timeoutMs = 5000, steps = 8 } = {}) {
    const from = await this._centerOf(fromSelector, timeoutMs);
    const to = await this._centerOf(toSelector, timeoutMs);
    await this._send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, button: 'none', buttons: 0 });
    await this._send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let step = 1; step <= steps; step++) {
      const x = from.x + ((to.x - from.x) * step) / steps;
      const y = from.y + ((to.y - from.y) * step) / steps;
      await this._send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    }
    await this._send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Click a selector and type text into it with real key events. */
  async type(selector, text, { timeoutMs = 5000, clear = false, delayMs = 0 } = {}) {
    await this.click(selector, { timeoutMs });
    if (clear) {
      const modifier = process.platform === 'darwin' ? 4 : 2;
      const selectAll = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: modifier };
      await this._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...selectAll });
      await this._send('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll });
      const backspace = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 };
      await this._send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...backspace });
      await this._send('Input.dispatchKeyEvent', { type: 'keyUp', ...backspace });
    }
    for (const char of Array.from(String(text))) {
      const desc = keyDescription(char);
      const base = { key: desc.key, code: desc.code };
      if (desc.keyCode) {
        base.windowsVirtualKeyCode = desc.keyCode;
        base.nativeVirtualKeyCode = desc.keyCode;
      }
      await this._send('Input.dispatchKeyEvent', { type: desc.text ? 'keyDown' : 'rawKeyDown', ...base, text: desc.text, unmodifiedText: desc.text });
      await this._send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      if (delayMs > 0) await delay(delayMs);
    }
  }

  /** Capture a PNG screenshot; writes it to `filePath` when given and returns the Buffer. */
  async screenshot(filePath, { fullPage = false } = {}) {
    const params = { format: 'png', fromSurface: true, captureBeyondViewport: fullPage };
    if (fullPage) {
      const metrics = await this._send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize ?? metrics.contentSize;
      params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
    }
    const { data } = await this._send('Page.captureScreenshot', params);
    const image = Buffer.from(data, 'base64');
    if (filePath) {
      fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
      fs.writeFileSync(filePath, image);
    }
    return image;
  }

  /** Close this page's target. */
  async close() {
    if (this._closed) return;
    this._closed = true;
    this._off();
    try {
      await this._cdp.send('Target.closeTarget', { targetId: this.targetId });
    } catch {
      // The browser or page is already gone.
    }
  }
}

async function closeState(state) {
  if (state.closing) return state.closing;
  state.closing = (async () => {
    active.delete(state);
    if (state.cdp) {
      try {
        await state.cdp.send('Browser.close');
      } catch {
        // The browser may close the socket before answering.
      }
    }
    if (state.exitInfo === null && state.child.pid !== undefined) {
      let exited = await settledOrTimeout(state.exited, 3000);
      if (exited === TIMED_OUT) {
        if (process.platform === 'win32') await killTree(state.child.pid);
        else state.child.kill('SIGKILL');
        exited = await settledOrTimeout(state.exited, 2000);
        if (exited === TIMED_OUT && state.exitInfo === null) {
          try {
            state.child.kill();
          } catch {
            // Already gone.
          }
          await settledOrTimeout(state.exited, 1000);
        }
      }
    }
    // Browser helper processes can outlive the main process and hold its pipes open.
    for (const stream of [state.child.stdout, state.child.stderr]) {
      if (!stream) continue;
      stream.destroy();
      stream.unref?.();
    }
    if (state.cdp) state.cdp.close();
    await removeProfile(state.profileDir);
  })();
  return state.closing;
}

/** Assert that the page is in English and shows no Japanese character in visible or DOM text,
 * attributes named title/aria-label/placeholder, or input values. */
export async function assertNoJapanese(page, label) {
  const got = await page.evaluate(`(() => {
    const re = /[\\u3000-\\u30ff\\u4e00-\\u9fff\\uff00-\\uffef]/;
    const found = [];
    if (re.test(document.title)) found.push('title: ' + document.title);
    const skip = { SCRIPT: true, STYLE: true };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      const p = node.parentNode;
      if (p && skip[p.tagName]) continue;
      if (re.test(node.nodeValue || '')) found.push('text: ' + node.nodeValue.trim().slice(0, 120));
    }
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
      for (const attr of ['title', 'aria-label', 'placeholder']) {
        if (el.hasAttribute(attr) && re.test(el.getAttribute(attr))) found.push(attr + ': ' + el.getAttribute(attr));
      }
    }
    for (const el of document.querySelectorAll('input, textarea')) {
      if (re.test(el.value || '')) found.push('value: ' + el.value.slice(0, 120));
    }
    return { lang: document.documentElement.lang, found };
  })()`);
  assert.equal(got.lang, 'en', label + ': html lang');
  assert.deepEqual(got.found, [], label + ': Japanese text found');
}

/**
 * Launch headless Chrome/Edge with a fresh profile and a random debugging port.
 * `fakeAudioFile` feeds that WAV to the fake microphone, once or, with
 * `fakeAudioLoops`, again and again; `args` adds flags.
 * `language` sets both the browser UI language and Accept-Language (default `ja`).
 */
export async function launchBrowser(options = {}) {
  const { fakeAudioFile, fakeAudioLoops = false, args = [], windowSize = { width: 1280, height: 800 }, startupTimeoutMs = 20_000, language = 'ja' } = options;
  const executable = findBrowser(options.executable);
  installHooks();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-'));
  const port = await freePort();
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-default-apps',
    '--disable-search-engine-choice-screen',
    '--metrics-recording-only',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--allow-loopback-in-peer-connection',
    `--window-size=${windowSize.width},${windowSize.height}`,
    '--hide-scrollbars',
    `--lang=${language}`,
    `--accept-lang=${language}`,
  ];
  if (fakeAudioFile) chromeArgs.push(`--use-file-for-fake-audio-capture=${path.resolve(fakeAudioFile)}${fakeAudioLoops ? '' : '%noloop'}`);
  chromeArgs.push(...args, 'about:blank');

  const child = spawn(executable, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  let stdout = '';
  child.stderr.setEncoding('utf8');
  child.stdout.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-20_000);
  });
  child.stdout.on('data', (chunk) => {
    stdout = (stdout + chunk).slice(-20_000);
  });
  const state = {
    child,
    executable,
    profileDir,
    port,
    cdp: null,
    exitInfo: null,
    closing: null,
    exited: null,
    ws: null,
    version: null,
  };
  state.exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      state.exitInfo = { code, signal };
      resolve(state.exitInfo);
    });
  });
  child.once('error', (err) => {
    if (state.exitInfo === null) state.exitInfo = { code: null, signal: null, error: err };
  });
  active.add(state);

  const fail = async (message) => {
    await closeState(state);
    throw new Error(`${message}${stderr.trim() || stdout.trim() ? `\n${(stderr + stdout).trim().slice(-4000)}` : ''}`);
  };

  let version = null;
  const deadline = performance.now() + startupTimeoutMs;
  for (;;) {
    if (state.exitInfo) {
      if (state.exitInfo.error) await fail(`could not start ${executable}: ${state.exitInfo.error.message}`);
      await fail(`browser ${executable} exited before its debugging port ${port} answered (code ${state.exitInfo.code}, signal ${state.exitInfo.signal})`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) });
      if (res.ok) {
        version = await res.json();
        break;
      }
    } catch {
      // Not listening yet.
    }
    if (performance.now() >= deadline) await fail(`browser ${executable} did not answer on its debugging port ${port} within ${startupTimeoutMs} ms`);
    await delay(50);
  }

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`DevTools WebSocket did not open within 5000 ms`) ), 5000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('DevTools WebSocket failed to open'));
    });
  }).catch(async (err) => {
    await fail(err.message);
  });
  state.ws = ws;
  const cdp = new CdpConnection(ws);
  state.cdp = cdp;
  state.version = version;

  const browser = {
    executable,
    pid: child.pid,
    port,
    profileDir,
    version,
    wsUrl: version.webSocketDebuggerUrl,
    pages: [],
    get running() {
      return state.exitInfo === null;
    },
    exited: state.exited,
    /** Open a new page, optionally navigating to url and waiting for load. */
    async open(url) {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page(browser, state, targetId, sessionId);
      browser.pages.push(page);
      try {
        await Promise.all([page._send('Page.enable'), page._send('Runtime.enable'), page._send('Network.enable'), page._send('Log.enable')]);
        if (url && url !== 'about:blank') await page.goto(url);
      } catch (err) {
        await page.close().catch(() => {});
        throw err;
      }
      return page;
    },
    /** Close the browser this object started and delete its temporary profile. */
    async close() {
      await closeState(state);
      for (const page of browser.pages) page._closed = true;
    },
    async [Symbol.asyncDispose]() {
      await this.close();
    },
  };
  return browser;
}
