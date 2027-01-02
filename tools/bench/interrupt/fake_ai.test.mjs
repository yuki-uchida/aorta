import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeWav, silence, speechLike } from '../../e2e/audio.mjs';
import { RATE } from '../callers/speech.mjs';
import { startAi } from './fake_ai.mjs';
import { REPLY_A, REPLY_B, SAID_A, SAID_B } from './protocol.mjs';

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
