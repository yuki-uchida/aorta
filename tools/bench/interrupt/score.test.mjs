import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePcm16, encodeWav, silence, speechLike, tone } from '../../e2e/audio.mjs';
import { gapIn } from '../work.mjs';
import { startAi } from './fake_ai.mjs';
import { REPLY_A, REPLY_B, SAID_A, SAID_B, TONES } from './protocol.mjs';
import { score, verdict } from './score.mjs';

const RATE = 16000;
const [BEGIN, TRIGGER, SAID, OVER] = [3000, 3800, 8000, 12000];

const sound = (text, ms) => encodePcm16(tone(TONES[text].hz, ms, { sampleRate: RATE, amplitude: 0.25 })).toString('base64');
/** A reply that comes as it is spoken, in the events of a caller. */
const spoken = (text, from, to) => Array.from({ length: (to - from) / 20 }, (_, i) => ({ at_us: (from + i * 20) * 1000, pcm: sound(text, 20) }));
const flush = (ms) => ({ at_us: ms * 1000 });
const answer = spoken(REPLY_B, 8700, 10000);
const trace = (events, more) => ({ rate: RATE, live: false, events, trigger_us: TRIGGER * 1000, said_us: SAID * 1000, over_us: OVER * 1000, lost: 0, ...more });
const near = (ms, wanted) => assert.ok(Math.abs(ms - wanted) <= 10, `${ms} ms, not ${wanted}`);

test('sound that the page had stored goes on until it is told to drop it', () => {
  const found = score(trace([...spoken(REPLY_A, BEGIN, 3920), flush(3930), ...answer]));
  near(found.stop_ms, 130);
  near(found.flush_ms, 130);
  near(found.reanswer_ms, 740); // 700, and the page stores three packets before it plays the first.
});

test('a contestant that sends the whole reply at once stops with its flush', () => {
  near(score(trace([{ at_us: BEGIN * 1000, pcm: sound(REPLY_A, 8000) }, flush(3950), ...answer])).stop_ms, 150);
});

test('a contestant that sends the whole reply at once and no flush is heard to the end', () => {
  assert.match(score(trace([{ at_us: BEGIN * 1000, pcm: sound(REPLY_A, 8000) }])).failed, /still heard after the caller had finished/);
});

test('a reply that stops only when the caller has finished doesn\'t count', () => {
  assert.match(score(trace([...spoken(REPLY_A, BEGIN, 8100), flush(8100), ...answer])).failed, /still heard after the caller had finished/);
});

test('a rest of the old reply that comes after the flush counts as not stopped', () => {
  near(score(trace([...spoken(REPLY_A, BEGIN, 3920), flush(3930), ...spoken(REPLY_A, 4500, 4600), ...answer])).stop_ms, 840);
});

test('a live call stops with its last packet, and an earlier pause doesn\'t move that', () => {
  const late = spoken(REPLY_A, BEGIN, 3920).map((one) => (one.at_us > 3.2e6 && one.at_us < 3.3e6 ? { ...one, at_us: 3.3e6 } : one));
  near(score(trace([...late, ...answer], { live: true })).stop_ms, 120);
});

test('a reply that was over, or never came, was not interrupted', () => {
  assert.match(score(trace([...spoken(REPLY_A, BEGIN, 3600), ...answer])).failed, /not being heard/);
  assert.match(score(trace([...answer])).failed, /not being heard/);
  assert.match(score(trace([], { trigger_us: undefined })).failed, /no answer/);
});

test('an interruption without an answer and a call that lost packets don\'t count', () => {
  const stopped = [...spoken(REPLY_A, BEGIN, 3920), flush(3930)];
  assert.match(score(trace([...stopped, ...spoken(REPLY_B, 8700, 9000)])).failed, /only \d+ ms of the answer/);
  assert.match(score(trace([...stopped, ...answer], { lost: 2 })).failed, /2 packets/);
});

test('a trial over WebRTC, which has no flush, has all its numbers', () => {
  const row = JSON.parse(JSON.stringify(verdict({ calls: [trace([...spoken(REPLY_A, BEGIN, 3920), ...answer], { live: true })], errors: [] })));
  assert.equal(gapIn(row), undefined);
  near(row.stop_ms, 120);
  assert.equal(verdict({ calls: [], errors: ['call 0 closed'] }).failed, 'call 0 closed');
});

test('the services tell the two utterances apart by their length, and the replies have no comma', async () => {
  const server = await startAi(0, [new Int16Array(3 * RATE), new Int16Array(5 * RATE)]);
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const heard = async (ms) => {
    const form = new FormData();
    const wav = encodeWav(Float32Array.from([...silence(500), ...(ms ? speechLike(ms) : []), ...silence(600)]));
    form.append('file', new Blob([wav]), 'a.wav');
    return (await (await fetch(`${url}/audio/transcriptions`, { method: 'POST', body: form })).json()).text;
  };
  const replyTo = async (content) => {
    const messages = [{ role: 'user', content: SAID_A }, { role: 'user', content }];
    return (await (await fetch(`${url}/chat/completions`, { method: 'POST', body: JSON.stringify({ messages }) })).json()).choices[0].message.content;
  };
  try {
    assert.deepEqual([await heard(0), await heard(2700), await heard(4700)], ['', SAID_A, SAID_B]);
    assert.deepEqual([await replyTo(SAID_A), await replyTo([{ type: 'text', text: SAID_B }])], [REPLY_A, REPLY_B]);
    assert.ok(![REPLY_A, REPLY_B].some((text) => text.includes(',')));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
