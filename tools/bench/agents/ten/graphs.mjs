// The TEN app's graphs, one for each call, because its WebSocket extension takes one caller.
const from = (extension) => [{ extension }];

/** `main_python` finds `main_control`'s neighbours by these names. All extensions share one thread, which costs TEN the least. */
const node = (name, addon, property) => ({ type: 'extension', name, addon, extension_group: 'one', property });

const graph = (port, ai, { interrupt = false } = {}) => ({
  nodes: [
    node('websocket_server', 'websocket_server', { port, host: '127.0.0.1', sample_rate: 16000, channels: 1, bytes_per_sample: 2 }),
    node('vad', 'ten_vad_python', { silence_duration_ms: 600, prefix_padding_ms: 100 }),
    node('stt', 'bench_stt', { url: ai }),
    node('llm', 'openai_llm2_python', { base_url: ai, api_key: 'none', model: 'fake', max_tokens: 512, prompt: 'You take bookings. Be brief.', proxy_url: '', frequency_penalty: 0.9 }),
    node('tts', 'openai_tts2_python', { params: { api_key: 'none', base_url: ai, model: 'tts-1', voice: 'alloy' } }),
    node('main_control', 'main_python', { greeting: '' }),
  ],
  connections: [
    {
      extension: 'main_control',
      data: [{ name: 'asr_result', source: from('stt') }, { name: 'tts_flush_end', source: from('tts') }],
      ...(interrupt ? { cmd: [{ name: 'start_of_sentence', source: from('vad') }] } : {}),
    },
    { extension: 'stt', cmd: [{ names: ['start_of_sentence', 'end_of_sentence'], source: from('vad') }] },
    {
      extension: 'websocket_server',
      audio_frame: [{ name: 'pcm_frame', dest: from('vad') }, { name: 'pcm_frame', source: from('tts') }],
      ...(interrupt ? { cmd: [{ name: 'flush', source: from('main_control') }] } : {}),
    },
    { extension: 'vad', audio_frame: [{ name: 'pcm_frame', dest: from('stt') }] },
  ],
});

/** The contents of `property.json` for `calls` calls, at the ports from `port` on. */
export const properties = (calls, port, ai, options = {}) => JSON.stringify({
  ten: {
    predefined_graphs: Array.from({ length: Math.max(1, calls) }, (_, i) => ({ name: `call${i}`, auto_start: true, graph: graph(port + i, ai, options) })),
    log: { handlers: [{ matchers: [{ level: 'warn' }], formatter: { type: 'plain', colored: false }, emitter: { type: 'console', config: { stream: 'stdout' } } }] },
  },
}, null, 1);
