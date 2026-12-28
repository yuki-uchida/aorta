// Runs the parrot's page scripts without a browser, to stop them at moments a browser can't hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE_JS_DIR = path.join(REPO_ROOT, 'apps/parrot/page/js');
const JS_ORDER = ['language.js', 'levels.js', 'worklets.js', 'ui.js', 'media.js', 'ws.js', 'rtc.js', 'app.js'];

function makeElement(id) {
  const listeners = new Map();
  return {
    id,
    textContent: '',
    disabled: false,
    dataset: {},
    style: {},
    attrs: new Map(),
    setAttribute(name, value) { this.attrs.set(name, String(value)); },
    getAttribute(name) { return this.attrs.get(name) ?? null; },
    addEventListener(type, fn) { listeners.set(type, fn); },
    click() { const fn = listeners.get('click'); if (fn) fn(); },
    pause() {},
    play() { return Promise.resolve(); },
    srcObject: null,
  };
}

function loadPage(mode) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  let resolveMic;
  const micPromise = new Promise((resolve) => { resolveMic = resolve; });
  const tracks = [];
  const windowListeners = new Map();
  const sandbox = {
    console,
    Math,
    Number,
    String,
    Array,
    Set,
    Error,
    Promise,
    Date,
    Float32Array,
    DataView,
    ArrayBuffer,
    JSON,
    Blob: class {},
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    performance: { now: () => 0 },
    location: { protocol: 'http:', host: '127.0.0.1:8080' },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false }),
    AudioContext: class {
      constructor() { this.state = 'running'; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    },
    AudioWorkletNode: class {},
    WebSocket: class { close() {} },
    RTCPeerConnection: class { close() {} },
    navigator: {
      language: 'ja-JP',
      mediaDevices: {
        getUserMedia: () => micPromise,
      },
    },
    document: {
      getElementById: getEl,
      querySelector: () => ({ value: mode }),
    },
    window: null,
  };
  sandbox.window = {
    AudioContext: sandbox.AudioContext,
    AudioWorkletNode: sandbox.AudioWorkletNode,
    matchMedia: sandbox.matchMedia,
    addEventListener(type, fn) { windowListeners.set(type, fn); },
    current: null,
  };
  const context = vm.createContext(sandbox);
  let code = '(function () {\n"use strict";\n';
  for (const name of JS_ORDER) code += fs.readFileSync(path.join(PAGE_JS_DIR, name), 'utf8') + '\n';
  code += '})();\n';
  vm.runInContext(code, context, { filename: 'parrot-page.js' });

  const makeStream = () => {
    const track = { stopped: false, stop() { this.stopped = true; } };
    tracks.push(track);
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    };
  };

  return {
    talkButton: getEl('talk'),
    stateEl: getEl('state'),
    tracks,
    resolveMicWithStream: () => resolveMic(makeStream()),
    firePageHide: () => { const fn = windowListeners.get('pagehide'); if (fn) fn(); },
  };
}

for (const mode of ['webrtc', 'websocket']) {
  test(`stopping while getUserMedia is pending stops the ${mode} microphone stream once it resolves`, async () => {
    const page = loadPage(mode);
    page.talkButton.click(); // start
    page.talkButton.click(); // stop immediately (double click before getUserMedia resolves)
    assert.equal(page.stateEl.textContent, '停止しました');
    page.resolveMicWithStream();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(page.tracks.length, 1);
    assert.equal(page.tracks[0].stopped, true, `expected ${mode} mic track to be stopped after cancel during getUserMedia`);
  });

  test(`pagehide while getUserMedia is pending stops the ${mode} microphone stream once it resolves`, async () => {
    const page = loadPage(mode);
    page.talkButton.click(); // start
    page.firePageHide();
    page.resolveMicWithStream();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(page.tracks.length, 1);
    assert.equal(page.tracks[0].stopped, true, `expected ${mode} mic track to be stopped after pagehide during getUserMedia`);
  });
}
