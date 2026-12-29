// lib/rtc over real sockets: our caller with our echo, our caller with Chrome, and Chrome with our echo.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { buildApp, startEcho } from './apps_helper.mjs';
import { launchBrowser } from './browser.mjs';

const SECONDS = 4;
const FRAMES_A_SECOND = 50;

/** Lets rtc_call offer to `url` with the given words and returns the JSON it ends with. */
async function callTo(url, ...words) {
  const { port, pathname } = new URL(url);
  const caller = spawn(buildApp('rtc_call'), [port, pathname, 'sendrecv', String(SECONDS), 'here', ...words], { windowsHide: true });
  let output = '';
  caller.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  await once(caller, 'close');
  return JSON.parse(output.trim().split('\n').at(-1));
}

/**
 * Starts a web server on a free port. `answer` gets the request and its body and says what to send back.
 * If it fails, only whoever asked is told. An error of its own would hide why the browser has gone.
 */
async function serve(answer) {
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    try {
      const { headers = {}, text } = await answer(request, body);
      response.writeHead(200, headers).end(text);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

/**
 * Each of the `count` tracks of rtc_call carries a tone of its own, so this also finds tracks that got mixed up.
 * One is sent as soon as the other side has agreed. The first frame must be back before more than `longestWait`
 * are out, for which a busy browser needs a while, and from then on the tone must be heard to the end.
 */
function assertHeardTones(result, count, longestWait = 25) {
  assert.equal(result.error, '');
  assert.equal(result.tracks.length, count);
  result.tracks.forEach((track, i) => {
    assert.equal(track.codec, 'Codec.Opus');
    assert.ok(Math.abs(track.hz - (440 + 220 * i)) < 10, `track ${i} came back wrong: ${JSON.stringify(track)}`);
    assert.ok(track.heard > 50, `heard only ${track.heard} frames of track ${i}`);
    assert.equal(track.held, 0, `track ${i} stopped after ${track.sent} frames`);
    assert.ok(track.waited <= longestWait, `track ${i} came back after ${track.waited} frames`);
    const due = track.sent - track.waited;
    assert.ok(track.heard > due - 25, `heard only ${track.heard} of ${due} frames of track ${i}`);
  });
}

/** rtc_call sends a message when the channel opens, after at most `longestWait` frames, and then every second. */
function assertEveryMessage(result, longestWait = 25) {
  const due = Math.floor(SECONDS - longestWait / FRAMES_A_SECOND);
  assert.ok(result.asked >= due, `only ${result.asked} of ${due} messages went out`);
  assert.equal(result.messages, result.asked);
}

/** Runs in the page: answers every offer of one call and sends back all that it hears and reads. */
async function answerInPage(sdp, setup) {
  const first = !window.pc;
  if (first) {
    window.pc = new RTCPeerConnection();
    const context = new AudioContext();
    await context.resume();
    pc.ontrack = ({ track, transceiver }) => {
      const stream = new MediaStream([track]);
      const player = new Audio();
      player.srcObject = stream;
      player.muted = true;
      player.play();
      const back = context.createMediaStreamDestination();
      context.createMediaStreamSource(stream).connect(back);
      transceiver.direction = 'sendrecv';
      transceiver.sender.replaceTrack(back.stream.getTracks()[0]);
    };
    pc.ondatachannel = ({ channel }) => {
      channel.onmessage = async ({ data }) => {
        channel.send(data);
        // Asked for while the call is up: the browser forgets it when the call ends.
        window.srtp = [...(await pc.getStats()).values()].find((s) => s.type === 'transport').srtpCipher;
      };
    };
  }
  await pc.setRemoteDescription({ type: 'offer', sdp });
  const answer = await pc.createAnswer();
  if (first) answer.sdp = answer.sdp.replaceAll('a=setup:active', `a=setup:${setup}`);
  await pc.setLocalDescription(answer);
  return pc.localDescription.sdp;
}

/**
 * Runs in the page: calls the echo with two tones and a channel, then adds a third tone and restarts ICE. It doesn't
 * learn of the echo's address for the protocol `barred`.
 */
async function callFromPage(url, barred) {
  const pc = new RTCPeerConnection();
  const context = new AudioContext();
  await context.resume();
  const analysers = [];
  const addTone = (frequency) => {
    const tone = new OscillatorNode(context, { frequency });
    const microphone = context.createMediaStreamDestination();
    tone.connect(microphone);
    tone.start();
    pc.addTrack(microphone.stream.getTracks()[0], microphone.stream);
  };
  pc.ontrack = ({ track, transceiver }) => {
    const stream = new MediaStream([track]);
    const player = new Audio();
    player.srcObject = stream;
    player.muted = true;
    player.play();
    analysers[Number(transceiver.mid)] = new AnalyserNode(context, { fftSize: 8192 });
    context.createMediaStreamSource(stream).connect(analysers[Number(transceiver.mid)]);
  };
  const negotiate = async () => {
    await pc.setLocalDescription();
    const response = await fetch(url, { method: 'POST', body: pc.localDescription.sdp });
    url = new URL(response.headers.get('location') ?? url, url);
    let sdp = await response.text();
    sdp = sdp.replaceAll(new RegExp(`a=candidate:\\S+ \\d+ ${barred} .*\\r\\n`, 'gi'), '');
    await pc.setRemoteDescription({ type: 'answer', sdp });
  };
  const logins = () => [pc.localDescription, pc.remoteDescription].map(({ sdp }) => sdp.match(/a=ice-ufrag:(\S+)/)[1]);
  const candidatesInUse = async () => {
    const stats = [...(await pc.getStats()).values()];
    const pair = stats.find((s) => s.id === stats.find((t) => t.type === 'transport').selectedCandidatePairId);
    return [pair.localCandidateId, pair.remoteCandidateId].map((id) => stats.find((s) => s.id === id));
  };
  const until = async (what, done) => {
    for (let i = 0; i < 200; i++) {
      if (await done()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`no ${what} in the page`);
  };
  const heard = () => analysers.filter(Boolean).map((analyser) => {
    const levels = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(levels);
    return (levels.indexOf(Math.max(...levels)) * context.sampleRate) / analyser.fftSize;
  });
  const hears = (...tones) => () => heard().length === tones.length && heard().every((hz, i) => Math.abs(hz - tones[i]) < 10);

  addTone(440);
  addTone(660);
  const channel = pc.createDataChannel('words');
  const messages = [];
  channel.onmessage = ({ data }) => messages.push(data);
  await negotiate();
  await until('open channel', () => channel.readyState === 'open');
  channel.send('before');
  await until('two tones', hears(440, 660));

  const before = logins();
  addTone(880);
  pc.restartIce();
  await negotiate();
  await until('new logins', () => logins().every((name, i) => name !== before[i]));
  await until('address of the new logins', async () => (await candidatesInUse()).every((c, i) => c.usernameFragment === logins()[i]));
  await until('three tones', hears(440, 660, 880));
  channel.send('after');
  await until('two messages', () => messages.length === 2);
  const { srtpCipher } = [...(await pc.getStats()).values()].find((s) => s.type === 'transport');
  return { messages, protocol: (await candidatesInUse())[1].protocol, srtpCipher };
}

test('our caller and our echo keep every tone and message while the call grows and ICE starts again', async () => {
  const echo = await startEcho();
  try {
    const result = await callTo(echo.url, 'tracks=2', 'data', 'more=1', 'restart=2');
    assertHeardTones(result, 3);
    assert.equal(result.restarts, 1);
    assertEveryMessage(result);
  } finally {
    await echo.stop();
  }
});

test('our caller and our echo talk when only TCP gets through', async () => {
  const echo = await startEcho('tcp', 'only=tcp');
  try {
    const result = await callTo(echo.url, 'tcp', 'only=tcp', 'data');
    assertHeardTones(result, 1);
    assert.equal(result.via, 'Via.Tcp');
    assertEveryMessage(result);
  } finally {
    await echo.stop();
  }
});

test('Chrome answers our offers as DTLS client and as DTLS server while the call grows and ICE starts again', async () => {
  const browser = await launchBrowser();
  try {
    await Promise.all(['active', 'passive'].map(async (setup) => {
      const page = await browser.open();
      const server = await serve(async (_, offer) => (
        { text: await page.evaluate(`(${answerInPage})(${JSON.stringify(offer)}, '${setup}')`) }
      ));
      try {
        const result = await callTo(server.url, 'tracks=2', 'data', 'more=1', 'restart=2');
        assertHeardTones(result, 3, 100);
        assert.equal(result.restarts, 1);
        assertEveryMessage(result, 100);
        // As DTLS server Chrome takes its own favourite of the profiles that we offer, which need not be GCM.
        if (setup === 'active') assert.equal(await page.evaluate('window.srtp'), 'SRTP_AEAD_AES_128_GCM');
      } finally {
        server.close();
      }
    }));
  } finally {
    await browser.close();
  }
});

test('Chrome calls our echo over UDP and over TCP, adds a track and starts ICE again', async () => {
  const echo = await startEcho('tcp');
  // The echo has no page of its own, and a page may only post to where it came from.
  const site = await serve(async ({ method, url }, body) => {
    if (method === 'GET') return { headers: { 'content-type': 'text/html' }, text: '<!doctype html>' };
    const reply = await fetch(new URL(url, echo.url), { method, body });
    return { headers: { location: reply.headers.get('location') }, text: await reply.text() };
  });
  const browser = await launchBrowser();
  try {
    await Promise.all(['udp', 'tcp'].map(async (protocol) => {
      const page = await browser.open(site.url);
      const result = await page.evaluate(`(${callFromPage})('${site.url}', '${protocol === 'tcp' ? 'udp' : 'tcp'}')`, { timeoutMs: 40_000 });
      assert.deepEqual(result, { messages: ['before', 'after'], protocol, srtpCipher: 'SRTP_AEAD_AES_128_GCM' });
    }));
  } finally {
    await browser.close();
    site.close();
    await echo.stop();
  }
});
