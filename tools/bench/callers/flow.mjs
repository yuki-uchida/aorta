// The assistant as our studio wants it: a flow whose one model node goes on for ever.
const node = (id, type, title, more) => ({ id, type, title, x: 0, y: 0, ...more });
const NEVER_MS = 3_600_000;

const flow = {
  version: 1,
  name: 'Bench',
  inputs: [],
  start: 'hello',
  nodes: [
    node('hello', 'listen', 'Hello', { variable: 'wish', silence_ms: NEVER_MS }),
    node('talk', 'model', 'Talk', {
      instructions: 'You take bookings. Be brief.',
      silence_ms: NEVER_MS,
      max_turns: 100_000,
      exits: [{ port: 'e1', label: 'Over', description: 'The caller said goodbye', variables: [] }],
    }),
    node('bye', 'end', 'End', { text: '' }),
  ],
  edges: [
    { from: 'hello', port: 'next', to: 'talk' },
    ...['e1', 'failed', 'silence'].map((port) => ({ from: 'talk', port, to: 'bye' })),
  ],
};

export const START = JSON.stringify({ type: 'start', flow, inputs: {}, real_calls: false });
