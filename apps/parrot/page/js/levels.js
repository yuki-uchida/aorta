const DB_FLOOR = -55;
const SPEECH_ON = 0.03;
const PARROT_ON = 0.02;
const PARROT_OFF = 0.01;
const PARROT_SILENCE_MS = 80;
const INTERRUPT_TIMEOUT_MS = 2500;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function rmsOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

function rmsToDb(rms) {
  return Math.max(DB_FLOOR, Math.round(20 * Math.log10(Math.max(rms, 1e-6))));
}

function rmsToPercent(rms) {
  const value = (20 * Math.log10(Math.max(rms, 1e-6)) - DB_FLOOR) / -DB_FLOOR;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function formatMs(ms) {
  return `${Math.round(Math.max(0, ms) * 10) / 10} ms`;
}

class LevelMeter {
  constructor(analyser) {
    this.analyser = analyser;
    this.buf = new Float32Array(analyser.fftSize);
    this.rms = 0;
    this.shown = 0;
  }
  read() {
    this.analyser.getFloatTimeDomainData(this.buf);
    this.rms = rmsOf(this.buf);
    const target = rmsToPercent(this.rms);
    if (reduceMotion.matches || target >= this.shown) this.shown = target;
    else this.shown = this.shown * 0.84 + target * 0.16;
    if (this.shown < 0.004) this.shown = 0;
    return this.rms;
  }
}

class InterruptionMeter {
  constructor(onReport) {
    this.onReport = onReport;
    this.reset();
  }
  reset() {
    this.audible = false;
    this.pending = false;
    this.belowSince = this.silentSince = null;
    this.start = 0;
  }
  update(now, micRms, parrotRms) {
    if (!this.audible) {
      if (parrotRms >= PARROT_ON) { this.audible = true; this.belowSince = null; }
    } else if (parrotRms < PARROT_OFF) {
      if (this.belowSince === null) this.belowSince = now;
      if (now - this.belowSince >= PARROT_SILENCE_MS) { this.audible = false; this.belowSince = null; }
    } else {
      this.belowSince = null;
    }
    if (!this.pending && this.audible && parrotRms >= PARROT_ON && micRms >= SPEECH_ON) {
      this.pending = true;
      this.start = now;
      this.silentSince = null;
    }
    if (this.pending) {
      if (parrotRms < PARROT_OFF) {
        if (this.silentSince === null) this.silentSince = now;
        if (now - this.silentSince >= PARROT_SILENCE_MS) {
          const elapsed = this.silentSince - this.start;
          this.pending = false;
          this.silentSince = null;
          if (elapsed >= 0) this.onReport(elapsed);
        }
      } else {
        this.silentSince = null;
      }
      if (this.pending && now - this.start > INTERRUPT_TIMEOUT_MS) {
        this.pending = false;
        this.silentSince = null;
      }
    }
    return this.audible;
  }
}
