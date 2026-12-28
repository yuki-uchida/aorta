const CAPTURE_SOURCE = `class ParrotCapture extends AudioWorkletProcessor {
constructor() {
  super();
  this.samples = new Float32Array(320);
  this.n = 0;
  this.out = new ArrayBuffer(640);
  this.view = new DataView(this.out);
}
process(inputs) {
  const channel = inputs[0] && inputs[0][0];
  for (let i = 0; i < 128; i++) {
    this.samples[this.n++] = channel ? channel[i] : 0;
    if (this.n < 320) continue;
    for (let j = 0; j < 320; j++) {
      let v = Math.round(this.samples[j] * 32767);
      if (v > 32767) v = 32767;
      if (v < -32768) v = -32768;
      this.view.setInt16(j * 2, v, true);
    }
    const buffer = this.out;
    this.port.postMessage(buffer, [buffer]);
    this.out = new ArrayBuffer(640);
    this.view = new DataView(this.out);
    this.n = 0;
  }
  return true;
}
}
registerProcessor('parrot-capture', ParrotCapture);
`;

const PLAYER_SOURCE = `class ParrotPlayer extends AudioWorkletProcessor {
constructor() {
  super();
  this.ring = new Float32Array(6400);
  this.r = this.w = this.n = 0;
  this.playing = false;
  this.fade = this.last = 0;
  this.port.onmessage = (event) => {
    const m = event.data;
    if (m.type === 'push') this.push(m.samples);
    else if (m.type === 'flush') this.flush();
  };
}
push(samples) {
  for (let i = 0; i < samples.length && this.n < 6400; i++) {
    this.ring[this.w] = samples[i];
    this.w = (this.w + 1) % 6400;
    this.n++;
  }
}
flush() {
  this.n = 0;
  this.r = this.w;
  if (this.playing) {
    this.playing = false;
    this.fade = 80;
  }
}
process(inputs, outputs) {
  const out = outputs[0][0];
  for (let i = 0; i < out.length; i++) {
    if (!this.playing && this.fade === 0 && this.n >= 960) this.playing = true;
    if (this.playing) {
      if (this.n === 0) {
        this.playing = false;
        this.fade = 80;
        out[i] = this.last * (this.fade / 80);
        this.fade--;
        continue;
      }
      const sample = this.ring[this.r];
      this.r = (this.r + 1) % 6400;
      this.n--;
      out[i] = this.last = sample;
    } else if (this.fade > 0) {
      out[i] = this.last * (this.fade / 80);
      this.fade--;
    } else {
      out[i] = this.last = 0;
    }
  }
  return true;
}
}
registerProcessor('parrot-player', ParrotPlayer);
`;

async function loadWorklets(ctx) {
  const urls = [CAPTURE_SOURCE, PLAYER_SOURCE].map((source) =>
    URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  );
  try {
    for (const url of urls) await ctx.audioWorklet.addModule(url);
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
