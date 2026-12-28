// lib/rtc as the side that offers: to our own echo and to a real Chrome, over real sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { buildApp, startEcho } from './apps_helper.mjs';
import { launchBrowser } from './browser.mjs';

const SECONDS = 2;

/** Lets rtc_call offer to `url` and returns the JSON it ends with. */
async function callTo(url) {
  const { port, pathname } = new URL(url);
  const caller = spawn(buildApp('rtc_call'), [port, pathname, 'sendrecv', String(SECONDS)], { windowsHide: true });
  let output = '';
  caller.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  await once(caller, 'close');
  return JSON.parse(output.trim().split('\n').at(-1));
}

function assertHeardTone(result, hz) {
  assert.equal(result.error, '');
  assert.ok(result.heard > SECONDS * 50 - 20, `heard only ${result.heard} frames`);
  assert.ok(Math.abs(hz - 440) < 10, `heard ${hz} Hz`);
}

/** Runs in the page: answers `offer`, plays a 440 Hz tone and measures what comes in. */
async function answerInPage(offer, setup) {
  const pc = new RTCPeerConnection();
  const context = new AudioContext();
  await context.resume();
  const tone = new OscillatorNode(context, { frequency: 440 });
  const microphone = context.createMediaStreamDestination();
  tone.connect(microphone);
  tone.start();
  const analyser = new AnalyserNode(context, { fftSize: 8192 });
  pc.ontrack = ({ track }) => {
    const stream = new MediaStream([track]);
    const player = new Audio();
    player.srcObject = stream;
    player.muted = true;
    player.play();
    context.createMediaStreamSource(stream).connect(analyser);
  };
  window.heardHz = () => {
    const levels = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(levels);
    return (levels.indexOf(Math.max(...levels)) * context.sampleRate) / analyser.fftSize;
  };
  await pc.setRemoteDescription({ type: 'offer', sdp: offer });
  pc.addTrack(microphone.stream.getTracks()[0], microphone.stream);
  const answer = await pc.createAnswer();
  answer.sdp = answer.sdp.replace('a=setup:active', `a=setup:${setup}`);
  await pc.setLocalDescription(answer);
  return pc.localDescription.sdp;
}

test('our caller and our echo hear the tone', async () => {
  const echo = await startEcho();
  try {
    const result = await callTo(echo.url);
    assertHeardTone(result, result.hz);
    assert.equal(result.codec, 'Codec.G722');
  } finally {
    await echo.stop();
  }
});

test('Chrome answers our offer as DTLS client and as DTLS server, and both sides hear the tone', async () => {
  const browser = await launchBrowser();
  try {
    await Promise.all(['active', 'passive'].map(async (setup) => {
      const page = await browser.open();
      const server = http.createServer(async (request, response) => {
        let offer = '';
        for await (const chunk of request) offer += chunk;
        response.end(await page.evaluate(`(${answerInPage})(${JSON.stringify(offer)}, '${setup}')`));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const calling = callTo(`http://127.0.0.1:${server.address().port}/`);
        const pageHears = page.waitFor('window.heardHz && Math.abs(heardHz() - 440) < 10', { timeoutMs: 10_000, description: `the tone with setup:${setup}` });
        const [result] = await Promise.all([calling, pageHears]);
        assertHeardTone(result, result.hz);
      } finally {
        server.close();
      }
    }));
  } finally {
    await browser.close();
  }
});
