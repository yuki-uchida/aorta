const el = {
  state: document.getElementById('state'),
  talk: document.getElementById('talk'),
  modes: document.getElementById('modes'),
  interrupt: document.getElementById('interrupt'),
  audio: document.getElementById('remote-audio'),
  mic: {
    meter: document.getElementById('mic-meter'),
    fill: document.getElementById('mic-fill'),
    readout: document.getElementById('mic-readout'),
  },
  parrot: {
    meter: document.getElementById('parrot-meter'),
    fill: document.getElementById('parrot-fill'),
    readout: document.getElementById('parrot-readout'),
  },
};

function setState(text, tone) {
  if (el.state.textContent !== text) el.state.textContent = text;
  el.state.dataset.tone = tone || '';
}

function setButton(label) {
  if (el.talk.textContent !== label) el.talk.textContent = label;
}

function setModesDisabled(disabled) {
  el.modes.disabled = disabled;
}

function renderMeter(side, meter) {
  const shown = meter ? meter.shown : 0;
  const rms = meter ? meter.rms : 0;
  side.fill.style.transform = `scaleX(${shown.toFixed(4)})`;
  const db = `${rmsToDb(rms)} dB`;
  if (side.readout.textContent !== db) side.readout.textContent = db;
  const now = String(Math.round(shown * 100));
  if (side.meter.getAttribute('aria-valuenow') !== now) side.meter.setAttribute('aria-valuenow', now);
}

function renderMeters(micMeter, parrotMeter) {
  renderMeter(el.mic, micMeter);
  renderMeter(el.parrot, parrotMeter);
}

function showInterrupt(ms) {
  const text = ms === null ? '—' : formatMs(ms);
  if (el.interrupt.textContent !== text) el.interrupt.textContent = text;
}

function selectedMode() {
  const checked = document.querySelector('input[name="mode"]:checked');
  return checked ? checked.value : 'webrtc';
}
