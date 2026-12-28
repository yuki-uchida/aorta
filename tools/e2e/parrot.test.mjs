// End-to-end tests for apps/parrot. Run with: node --test tools/e2e/parrot.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { decodePcm16, encodeWav, goertzelPower, silence, speechLike, strongestFrequency, tone } from './audio.mjs';
import {
  collectAnswer,
  openWebSocket,
  sendSilenceUntil,
  startParrot,
  streamSamples,
  strongestFromFrames,
  waitUntil,
  withApp,
  wsUpgrade,
} from './apps_helper.mjs';

const TIMED_OUT = Symbol('timed out');

async function within(promise, ms, message) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    const value = await Promise.race([promise, timeout]);
    if (value === TIMED_OUT) throw new Error(message);
    return value;
  } finally {
    clearTimeout(timer);
  }
}

// speechLike gives an energy-based detector something to fire on; the tone marks it.
function speechWithTone(durationMs, freqHz, { speechAmplitude = 0.42, toneAmplitude = 0.32 } = {}) {
  const speech = speechLike(durationMs, { sampleRate: 16000, amplitude: speechAmplitude });
  const toneSamples = tone(freqHz, durationMs, { sampleRate: 16000, amplitude: toneAmplitude });
  const out = new Float32Array(speech.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, speech[i] + toneSamples[i]));
  return out;
}

function lastSoundFrameAt(stream) {
  const sound = stream.frames.filter((frame) => frame.hasSound);
  assert.ok(sound.length > 0, 'the test utterance had no sound frames');
  return sound[sound.length - 1].at + 20;
}

function assertToneNear(answer, expectedHz, toleranceHz, label) {
  assert.ok(answer.voicedFrames.length > 0, `${label}: no voiced frames in the answer; got ${answer.frames.length} frames total`);
  const peak = strongestFromFrames(answer.voicedFrames);
  assert.ok(
    Math.abs(peak - expectedHz) <= toleranceHz,
    `${label}: expected about ${expectedHz} Hz, strongest was ${peak.toFixed(1)} Hz (answer ${answer.durationMs} ms, ${answer.voicedFrames.length}/${answer.frames.length} voiced frames)`,
  );
  return peak;
}

// Counts the frames with sound: a recording also holds up to 300 ms from before the words.
function assertLengthWithin(answer, originalMs, label, tolerance = 0.15) {
  const expected = originalMs / 1.25;
  const slack = expected * tolerance;
  assert.ok(
    Math.abs(answer.voicedDurationMs - expected) <= slack,
    `${label}: answer sounded for ${answer.voicedDurationMs} ms, expected ${expected} ms ± ${slack.toFixed(0)} ms (original ${originalMs} ms played 1.25x faster)`,
  );
}

test('parrot answers speechLike with a 400 Hz tone within 2 s, about 1/1.25 as long and near 500 Hz', async () => {
  await withApp(startParrot, async (app) => {
    const client = await openWebSocket(app.wsUrl, { label: 'parrot /talk' });
    try {
      const inputMs = 2000;
      const input = speechWithTone(inputMs, 400);
      assert.equal(strongestFrequency(input, { sampleRate: 16000, candidates: [300, 400, 500] }), 400);
      const fromSeq = client.nextSeq;
      const sent = await streamSamples(client, input);
      const soundEndedAt = lastSoundFrameAt(sent);
      await sendSilenceUntil(client, () => false, { maxMs: 2500 });
      const answer = await collectAnswer(client, { fromSeq, timeoutMs: 5000, description: 'the parrot answer' });
      const heardAfterMs = answer.firstVoicedAt - soundEndedAt;
      assert.ok(
        heardAfterMs <= 2000,
        `answer must be heard within 2 s of the speech ending, took ${heardAfterMs.toFixed(0)} ms (${client.describe(fromSeq)})`,
      );
      assertLengthWithin(answer, inputMs, 'parrot answer');
      assertToneNear(answer, 500, 25, 'parrot answer tone (400 Hz played 1.25x faster)');
    } finally {
      await client.close().catch(() => {});
    }
  });
});

test('parrot streams its answer in real time: never more than 400 ms ahead of the clock', async () => {
  await withApp(startParrot, async (app) => {
    const client = await openWebSocket(app.wsUrl, { label: 'parrot /talk' });
    try {
      const inputMs = 2400;
      const input = speechWithTone(inputMs, 400);
      const fromSeq = client.nextSeq;
      await streamSamples(client, input);
      await sendSilenceUntil(client, () => false, { maxMs: 2600 });
      const answer = await collectAnswer(client, { fromSeq, timeoutMs: 6000, description: 'the real-time answer' });
      assert.ok(answer.frames.length >= 30, `expected a long answer, got ${answer.frames.length} frames`);
      let maxAhead = -Infinity;
      let maxAheadAt = -1;
      answer.frames.forEach((frame, index) => {
        const ahead = (index + 1) * 20 - (frame.at - answer.firstFrameAt);
        if (ahead > maxAhead) {
          maxAhead = ahead;
          maxAheadAt = index;
        }
      });
      assert.ok(
        maxAhead <= 400,
        `answer was ${maxAhead.toFixed(0)} ms ahead of the clock at frame ${maxAheadAt} (limit 400 ms; ${answer.frames.length} frames, ${answer.durationMs} ms of audio)`,
      );
      const span = answer.lastVoicedAt - answer.firstFrameAt;
      assert.ok(
        span >= answer.durationMs * 0.75,
        `answer arrived too slowly: ${answer.frames.length} frames (${answer.durationMs} ms of audio) took ${span.toFixed(0)} ms from first to last voiced frame`,
      );
      assert.ok(
        span <= answer.durationMs * 1.25 + 300,
        `answer took too long to arrive: ${answer.durationMs} ms of audio took ${span.toFixed(0)} ms wall time`,
      );
      assertLengthWithin(answer, inputMs, 'real-time answer');
    } finally {
      await client.close().catch(() => {});
    }
  });
});

test('parrot flushes an old answer within 500 ms when interrupted, stops its sound and answers the new words', async () => {
  await withApp(startParrot, async (app) => {
    const client = await openWebSocket(app.wsUrl, { label: 'parrot /talk' });
    try {
      const fromSeq = client.nextSeq;
      await streamSamples(client, speechWithTone(2000, 300));
      const firstAnswerStarted = await sendSilenceUntil(client, () => client.binaryMessages(fromSeq).length > 0, { maxMs: 2500 });
      assert.ok(firstAnswerStarted.met, `no answer started for the first utterance; ${client.describe(fromSeq)}`);
      await waitUntil(
        () => {
          const frames = client.binaryMessages(fromSeq);
          return frames.length >= 8 ? frames : null;
        },
        { timeoutMs: 2000, description: 'the first answer to be mid-stream (8 frames)' },
      );

      const newMs = 1200;
      const newSpeechStartedAt = performance.now();
      const newStream = await streamSamples(client, speechWithTone(newMs, 800));
      await sendSilenceUntil(client, () => false, { maxMs: 2500 });

      const flush = await client.waitForText((json) => json.type === 'flush', {
        fromSeq,
        timeoutMs: 1500,
        description: 'a {"type":"flush"} text message after interrupting the answer',
      }).catch((err) => {
        throw new Error(`${err.message}; new speech ran ${newStream.startedAt.toFixed(0)}..${newStream.endedAt.toFixed(0)} ms, now ${performance.now().toFixed(0)} ms`);
      });
      const flushDelay = flush.at - newSpeechStartedAt;
      assert.ok(
        flushDelay >= -20 && flushDelay <= 500,
        `flush should come within 500 ms of the new speech starting, came after ${flushDelay.toFixed(0)} ms (${client.describe(fromSeq, 12)})`,
      );

      const postFlush = client.messages.filter((msg) => msg.seq > flush.seq && msg.kind === 'binary');
      const oldSoundAfterFlush = [];
      for (const msg of postFlush) {
        if (msg.rms < 0.008) continue;
        const samples = decodePcm16(msg.data);
        const oldPower = goertzelPower(samples, 375, 16000);
        const newPower = goertzelPower(samples, 1000, 16000);
        // Below 1e-3 the frame holds neither tone, only an edge of the new answer.
        if (oldPower > 1e-3 && oldPower > newPower) {
          oldSoundAfterFlush.push({ seq: msg.seq, afterFlushMs: msg.at - flush.at, oldPower, newPower });
        }
      }
      assert.deepEqual(
        oldSoundAfterFlush,
        [],
        `old answer sound (about 375 Hz) arrived after the flush: ${JSON.stringify(oldSoundAfterFlush)}; frames after flush: ${postFlush.length}`,
      );

      const newAnswer = await collectAnswer(client, {
        fromSeq: flush.seq + 1,
        timeoutMs: 5000,
        description: 'the answer to the interrupting words (about 1000 Hz)',
      });
      assert.ok(newAnswer.firstVoicedAt >= flush.at, 'new answer sound must start after the flush');
      assertToneNear(newAnswer, 1000, 35, 'answer to the interrupting words');
      assertLengthWithin(newAnswer, newMs, 'answer to the interrupting words');
    } finally {
      await client.close().catch(() => {});
    }
  });
});

test('two parrot conversations at once keep their own pitch', async () => {
  await withApp(startParrot, async (app) => {
    const first = await openWebSocket(app.wsUrl, { label: 'first conversation' });
    const second = await openWebSocket(app.wsUrl, { label: 'second conversation' });
    try {
      const seqFirst = first.nextSeq;
      const seqSecond = second.nextSeq;
      const wordMs = 1600;
      await Promise.all([
        (async () => {
          await streamSamples(first, speechWithTone(wordMs, 300));
          await sendSilenceUntil(first, () => false, { maxMs: 2000 });
        })(),
        (async () => {
          await streamSamples(second, speechWithTone(wordMs, 800));
          await sendSilenceUntil(second, () => false, { maxMs: 2000 });
        })(),
      ]);
      const [answerFirst, answerSecond] = await Promise.all([
        collectAnswer(first, { fromSeq: seqFirst, timeoutMs: 6000, description: 'the first conversation answer (about 375 Hz)' }),
        collectAnswer(second, { fromSeq: seqSecond, timeoutMs: 6000, description: 'the second conversation answer (about 1000 Hz)' }),
      ]);
      const peakFirst = assertToneNear(answerFirst, 375, 25, 'first conversation');
      const peakSecond = assertToneNear(answerSecond, 1000, 35, 'second conversation');
      assert.ok(peakFirst < 500, `first conversation heard ${peakFirst.toFixed(1)} Hz, which looks mixed with the second`);
      assert.ok(peakSecond > 800, `second conversation heard ${peakSecond.toFixed(1)} Hz, which looks mixed with the first`);
      assertLengthWithin(answerFirst, wordMs, 'first conversation');
      assertLengthWithin(answerSecond, wordMs, 'second conversation');
    } finally {
      await Promise.allSettled([first.close(), second.close()]);
    }
  });
});

test('the 17th parrot conversation gets 503 and a new one works after one of the 16 leaves', async () => {
  await withApp(startParrot, async (app) => {
    const held = [];
    let newcomer = null;
    try {
      for (let i = 0; i < 16; i++) held.push(await openWebSocket(app.wsUrl, { label: `held conversation ${i + 1}` }));
      const origin = `http://127.0.0.1:${app.port}`;
      const seventeenth = await wsUpgrade(app.port, '/talk', { headers: { Origin: origin } });
      if (seventeenth.upgraded) seventeenth.socket.destroy();
      assert.equal(seventeenth.upgraded, false, 'the 17th conversation should not get a 101 upgrade');
      assert.equal(
        seventeenth.status,
        503,
        `the 17th conversation should get 503, got ${seventeenth.status} ${seventeenth.body?.toString('utf8').slice(0, 200)}`,
      );

      const closed = await held.pop().close();
      assert.ok(closed, 'closing one held conversation should finish');
      let lastError = null;
      newcomer = await waitUntil(
        async () => {
          try {
            return await openWebSocket(app.wsUrl, { timeoutMs: 900, label: '17th conversation after one left' });
          } catch (err) {
            lastError = err;
            return null;
          }
        },
        {
          timeoutMs: 4000,
          intervalMs: 40,
          description: `a new conversation to open after one of the 16 left (last error: ${lastError?.message})`,
        },
      ).catch((err) => {
        throw new Error(`${err.message}; last error: ${lastError?.message}`);
      });

      const fromSeq = newcomer.nextSeq;
      await streamSamples(newcomer, speechWithTone(1200, 400));
      await sendSilenceUntil(newcomer, () => false, { maxMs: 2000 });
      const answer = await collectAnswer(newcomer, { fromSeq, timeoutMs: 5000, description: 'the 17th conversation answer (about 500 Hz)' });
      assertToneNear(answer, 500, 25, '17th conversation');
    } finally {
      if (newcomer) await newcomer.close().catch(() => {});
      await Promise.allSettled(held.map((client) => client.close({ timeoutMs: 500 })));
    }
  });
});

test('parrot refuses foreign Origin, wrong Host and unknown paths; oversized messages and broken frames close only their own connection', async () => {
  await withApp(startParrot, async (app) => {
    const origin = `http://127.0.0.1:${app.port}`;
    const host = `127.0.0.1:${app.port}`;

    const foreign = await wsUpgrade(app.port, '/talk', { headers: { Origin: 'http://evil.example', Host: host } });
    if (foreign.upgraded) foreign.socket.destroy();
    assert.equal(foreign.upgraded, false, 'a foreign Origin must not be upgraded');
    assert.equal(foreign.status, 403, `foreign Origin should get 403, got ${foreign.status}`);

    const wrongHost = await wsUpgrade(app.port, '/talk', { headers: { Origin: origin, Host: 'evil.example' } });
    if (wrongHost.upgraded) wrongHost.socket.destroy();
    assert.equal(wrongHost.upgraded, false, 'a wrong Host must not be upgraded');
    assert.equal(wrongHost.status, 403, `wrong Host should get 403, got ${wrongHost.status}`);

    const sameOrigin = await wsUpgrade(app.port, '/talk', { headers: { Origin: origin, Host: host } });
    assert.equal(sameOrigin.upgraded, true, `same-origin handshake should be 101, got ${sameOrigin.status} ${sameOrigin.body?.toString('utf8').slice(0, 200)}`);
    assert.equal(sameOrigin.status, 101);
    sameOrigin.socket.destroy();

    const unknown = await fetch(new URL('/definitely-not-a-path', app.url), { signal: AbortSignal.timeout(5000) });
    assert.equal(unknown.status, 404, 'an unknown path should get 404');
    await unknown.text().catch(() => {});

    const bystander = await openWebSocket(app.wsUrl, { label: 'bystander conversation' });
    const glutton = await openWebSocket(app.wsUrl, { label: 'oversized-message conversation' });
    try {
      let sendError = null;
      try {
        glutton.send(Buffer.alloc(8 * 1024 * 1024, 1), 'oversized 8 MiB binary message');
      } catch (err) {
        sendError = err.message;
      }
      await glutton.waitClosed(3000, 'the connection that sent an 8 MiB message to close');
      assert.ok(glutton.closed, `oversized message connection should close${sendError ? ` (send error: ${sendError})` : ''}`);
      assert.equal(bystander.open, true, `bystander must stay open after another connection sent an oversized message; ${bystander.describe()}`);

      const raw = await wsUpgrade(app.port, '/talk', { headers: { Origin: origin, Host: host } });
      assert.equal(raw.upgraded, true, `raw handshake for the broken-frame test should be 101, got ${raw.status}`);
      raw.socket.resume();
      const rawClosed = new Promise((resolve) => raw.socket.once('close', () => resolve(true)));
      // FIN + RSV1 set + text opcode, masked empty payload: a frame no extension allows.
      raw.socket.write(Buffer.from([0xc1, 0x80, 0x00, 0x00, 0x00, 0x00]));
      let brokenClosed;
      try {
        brokenClosed = await within(rawClosed, 2500, 'the connection that sent a broken frame (RSV1 set, opcode text) was not closed within 2500 ms');
      } catch (err) {
        raw.socket.destroy();
        throw err;
      }
      assert.equal(brokenClosed, true);
      assert.equal(bystander.open, true, `bystander must stay open after another connection sent a broken frame; ${bystander.describe()}`);

      const fromSeq = bystander.nextSeq;
      await streamSamples(bystander, speechWithTone(1200, 400));
      await sendSilenceUntil(bystander, () => false, { maxMs: 2000 });
      const answer = await collectAnswer(bystander, { fromSeq, timeoutMs: 5000, description: 'the bystander conversation answer after the bad connections closed' });
      assertToneNear(answer, 500, 25, 'bystander conversation after attacks');
    } finally {
      await Promise.allSettled([bystander.close(), glutton.close({ timeoutMs: 500 })]);
    }
  });
});

// ---------------------------------------------------------------------------
// The page from branch t3/23fb9a32: ids and globals are read from its source.
// ---------------------------------------------------------------------------

async function pageStatus(page) {
  return page.evaluate(`(() => {
    const state = document.getElementById('state');
    const talk = document.getElementById('talk');
    const mic = document.getElementById('mic-meter');
    const parrot = document.getElementById('parrot-meter');
    const interrupt = document.getElementById('interrupt');
    return {
      state: state ? state.textContent : null,
      tone: state ? state.dataset.tone : null,
      button: talk ? talk.textContent : null,
      mic: mic ? Number(mic.getAttribute('aria-valuenow')) : null,
      parrot: parrot ? Number(parrot.getAttribute('aria-valuenow')) : null,
      micReadout: document.getElementById('mic-readout')?.textContent ?? null,
      parrotReadout: document.getElementById('parrot-readout')?.textContent ?? null,
      interrupt: interrupt ? interrupt.textContent : null,
      phase: typeof current !== 'undefined' && current ? current.phase : null,
      mode: document.querySelector('input[name="mode"]:checked')?.value ?? null,
    };
  })()`);
}

async function waitPage(page, predicate, { timeoutMs = 10_000, description = 'page state' } = {}) {
  let last = null;
  try {
    return await waitUntil(
      async () => {
        last = await pageStatus(page);
        return predicate(last) ? last : null;
      },
      { timeoutMs, intervalMs: 40, description },
    );
  } catch (err) {
    const extras = `last page state: ${JSON.stringify(last)}; console errors: ${JSON.stringify(page.consoleErrors)}; failed requests: ${JSON.stringify(page.failedRequests)}`;
    throw new Error(`${err.message}; ${extras}`);
  }
}

function writeMicWav(dir) {
  const file = path.join(dir, 'parrot-speech.wav');
  const rate = 48000;
  const samples = new Float32Array(
    silence(600, { sampleRate: rate }).length + speechLike(2200, { sampleRate: rate, amplitude: 0.55 }).length + silence(7000, { sampleRate: rate }).length,
  );
  let offset = 0;
  for (const part of [silence(600, { sampleRate: rate }), speechLike(2200, { sampleRate: rate, amplitude: 0.55 }), silence(7000, { sampleRate: rate })]) {
    samples.set(part, offset);
    offset += part.length;
  }
  fs.writeFileSync(file, encodeWav(samples, { sampleRate: rate }));
  return file;
}

async function browserConversation(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-e2e-parrot-page-'));
  const wav = writeMicWav(dir);
  await withApp(startParrot, async (app) => {
    const browser = await launchBrowser({ fakeAudioFile: wav });
    let page = null;
    try {
      page = await browser.open(app.url);
      const idle = await waitPage(page, (s) => s.button === '話す' && typeof s.state === 'string' && s.state.length > 0, {
        timeoutMs: 8000,
        description: 'the parrot page to show its idle state (button 話す)',
      });
      const radio = `input[name="mode"][value="${mode}"]`;
      await page.click(radio);
      assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(radio)}).checked`), true, `the ${mode} radio should be selected`);
      await page.click('#talk');

      const active = await waitPage(page, (s) => s.button === 'やめる' && s.tone !== 'error' && s.state !== '接続しています…', {
        timeoutMs: mode === 'webrtc' ? 12_000 : 9000,
        description: `the page to become active over ${mode} (button やめる, not an error)`,
      });
      const micLoud = await waitPage(page, (s) => s.mic >= 20, {
        timeoutMs: 6000,
        description: `the microphone meter to rise above 20% while the fake microphone plays (state ${JSON.stringify(active.state)}, readout ${JSON.stringify(active.micReadout)})`,
      });
      const speaking = await waitPage(page, (s) => s.state === 'オウムが話しています' && s.parrot >= 20, {
        timeoutMs: 9000,
        description: 'the page to show the parrot speaking (state オウムが話しています, parrot meter ≥ 20)',
      });
      const finished = await waitPage(page, (s) => s.state === '聞いています' && s.parrot < 20, {
        timeoutMs: 7000,
        description: 'the parrot to finish answering (state 聞いています, parrot meter < 20)',
      });
      if (mode === 'webrtc') {
        const stats = await page.evaluate(`(async () => {
          if (typeof current === 'undefined' || !current || !current.pc) return { error: 'page has no current RTCPeerConnection' };
          const report = await current.pc.getStats();
          const inbound = [];
          const remoteInbound = [];
          report.forEach((entry) => {
            if (entry.type === 'inbound-rtp' && (entry.kind === 'audio' || entry.mediaType === 'audio')) {
              inbound.push({ packetsReceived: entry.packetsReceived ?? 0, packetsLost: entry.packetsLost ?? 0, jitter: entry.jitter ?? null, audioLevel: entry.audioLevel ?? null, totalSamplesReceived: entry.totalSamplesReceived ?? null });
            }
            if (entry.type === 'remote-inbound-rtp' && (entry.kind === 'audio' || entry.mediaType === 'audio')) {
              remoteInbound.push({ packetsLost: entry.packetsLost ?? 0, fractionLost: entry.fractionLost ?? null, roundTripTime: entry.roundTripTime ?? null });
            }
          });
          return { connectionState: current.pc.connectionState, inbound, remoteInbound };
        })()`);
        assert.ok(!stats.error, `getStats failed: ${JSON.stringify(stats)}`);
        assert.ok(Array.isArray(stats.inbound) && stats.inbound.length >= 1, `getStats should have an audio inbound-rtp report: ${JSON.stringify(stats)}`);
        const received = stats.inbound.reduce((sum, entry) => sum + entry.packetsReceived, 0);
        const lost = stats.inbound.reduce((sum, entry) => sum + entry.packetsLost, 0);
        assert.ok(received >= 20, `WebRTC should have received the answer packets; getStats: ${JSON.stringify(stats)}`);
        assert.equal(lost, 0, `WebRTC audio should end with no lasting packet loss; getStats: ${JSON.stringify(stats)}`);
        assert.notEqual(stats.connectionState, 'failed', `WebRTC connection state: ${stats.connectionState}`);
        if (stats.connectionState !== undefined) assert.equal(stats.connectionState, 'connected', `WebRTC should still be connected; getStats: ${JSON.stringify(stats)}`);
      }
      const uncaught = page.consoleErrors.filter((e) => e.source === 'exception' || e.type === 'uncaught' || /uncaught/i.test(e.text));
      assert.deepEqual(uncaught, [], `page had uncaught errors over ${mode}`);
      await page.click('#talk');
      const stopped = await waitPage(page, (s) => s.button === '話す' && s.state === '停止しました' && s.tone !== 'error', {
        timeoutMs: 5000,
        description: 'the page to stop and return to idle (停止しました, button 話す)',
      });
      return { idle, active, micLoud, speaking, finished, stopped };
    } catch (err) {
      if (page) {
        const state = await pageStatus(page).catch(() => null);
        const extras = `\npage state at failure: ${JSON.stringify(state)}\nconsole errors: ${JSON.stringify(page.consoleErrors)}\nfailed requests: ${JSON.stringify(page.failedRequests)}\nlaunched browser: ${browser.executable} pid ${browser.pid}`;
        err.message += extras;
      }
      throw err;
    } finally {
      await browser.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('parrot page over WebSocket hears the answer: state, mic and parrot meters change and return to listening', async () => {
  await browserConversation('websocket');
});

test('parrot page over WebRTC hears the answer: state and meters change, getStats shows audio packets received with no lasting loss', async () => {
  await browserConversation('webrtc');
});

test('parrot page in English shows no Japanese text in text, title, aria-label or placeholder', async () => {
  await withApp(startParrot, async (app) => {
    const browser = await launchBrowser({ language: 'en-US' });
    let page = null;
    try {
      page = await browser.open(app.url);
      const noJapanese = async (label) => {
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
      };
      await page.waitFor('document.getElementById("state").textContent === "Stopped" && document.getElementById("talk").textContent === "Talk"', { timeoutMs: 8000, description: 'English parrot idle state' });
      assert.equal(await page.evaluate('navigator.language'), 'en-US');
      assert.equal(await page.evaluate('document.title'), 'Parrot');
      await noJapanese('idle');
      await page.click('#talk');
      await page.waitFor('document.getElementById("state").textContent.length > 0 && document.getElementById("talk").textContent === "Stop"', { timeoutMs: 5000, description: 'English parrot starting state' });
      await noJapanese('connecting or listening');
      await page.click('#talk');
      await page.waitFor('document.getElementById("state").textContent === "Stopped" && document.getElementById("talk").textContent === "Talk"', { timeoutMs: 5000, description: 'English parrot stopped state' });
      await noJapanese('stopped');
    } finally {
      await browser.close().catch(() => {});
    }
  });
});
