// Virtual speaker and interruption scorer shared by WebSocket and WebRTC benchmarks.
import {
  ANSWER_A_MS,
  CONFIRM_QUIET_MS,
  FRAME_MS,
  MAX_SPEAKER_QUEUE_MS,
  MIN_REANSWER_MS,
  TRIGGER_PLAYED_MS,
  WS_PREBUFFER_MS,
  classifyWindow,
} from './protocol.mjs';
import { median } from '../work.mjs';

const INT16_SCALE = 32768;

/**
 * Real-time simulated playback device.
 *
 * Audio pushed into the speaker is NOT credited immediately: it enters a bounded queue, waits
 * for `prebufferMs` before playback starts, and drains strictly at `sampleRate` against a
 * monotonic clock. Every arrival or flush advances playback to `nowMs` first, so results do not
 * depend on JS timer granularity and bursty senders cannot look instantaneously finished.
 */
export class VirtualSpeaker {
  constructor({
    sampleRate,
    prebufferMs = WS_PREBUFFER_MS,
    maxQueueMs = MAX_SPEAKER_QUEUE_MS,
    onWindow = () => {},
  }) {
    this.sampleRate = sampleRate;
    this.windowSize = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
    this.prebufferSamples = Math.round((prebufferMs * sampleRate) / 1000);
    this.maxQueueSamples = Math.round((maxQueueMs * sampleRate) / 1000);
    this.onWindow = onWindow;

    /** Queued chunks of Float32Array (PCM) or pre-classified `{ kind, samples }` blocks. */
    this._queue = [];
    this._queuedSamples = 0;
    this._playedScratch = new Float32Array(this.windowSize);
    this._playedFilled = 0;

    this.playing = false;
    this._originMs = 0;
    this._playedSinceOrigin = 0;
    this.overflow = false;
    this.discardedMs = 0;
  }

  /** Milliseconds of audio currently queued (after advancing to `nowMs`). */
  queuedMs(nowMs) {
    this.advance(nowMs);
    return (this._queuedSamples * 1000) / this.sampleRate;
  }

  /** Advances real-time playback up to `nowMs`, emitting every completed 20 ms window. */
  advance(nowMs) {
    if (!this.playing) {
      if (this._queuedSamples > 0 && this._queuedSamples >= this.prebufferSamples) {
        this.playing = true;
        this._originMs = nowMs;
        this._playedSinceOrigin = 0;
      } else {
        return;
      }
    }
    if (nowMs <= this._originMs) return;
    const target = Math.floor(((nowMs - this._originMs) * this.sampleRate) / 1000);
    let due = target - this._playedSinceOrigin;
    if (due <= 0) return;

    while (due > 0 && this._queue.length > 0) {
      const head = this._queue[0];
      const available = head.length - head.offset;
      const take = Math.min(due, available);
      if (head.kind !== undefined) {
        this._playedSinceOrigin += take;
        this._queuedSamples -= take;
        head.offset += take;
        due -= take;
        const endMs = this._originMs + (this._playedSinceOrigin * 1000) / this.sampleRate;
        if (head.offset >= head.length) {
          this._queue.shift();
          this.onWindow({ startMs: endMs - head.durationMs, endMs, kind: head.kind, durationMs: head.durationMs });
        }
      } else {
        this._consumePcm(head.data, head.offset, take);
        head.offset += take;
        this._queuedSamples -= take;
        due -= take;
        if (head.offset >= head.length) this._queue.shift();
      }
    }

    if (this._queuedSamples === 0) {
      // If a trailing partial window (>= half a frame) finished playing, classify and emit it once dry.
      if (this._playedFilled >= Math.floor(this.windowSize / 2)) {
        const endMs = this._originMs + (this._playedSinceOrigin * 1000) / this.sampleRate;
        const partial = this._playedScratch.subarray(0, this._playedFilled);
        const dur = (this._playedFilled * 1000) / this.sampleRate;
        this.onWindow({ startMs: endMs - dur, endMs, kind: classifyWindow(partial, this.sampleRate), durationMs: dur });
      }
      this._playedFilled = 0;
      this.playing = false;
    }
  }

  _consumePcm(data, offset, count) {
    let pos = offset;
    let remaining = count;
    while (remaining > 0) {
      const need = this.windowSize - this._playedFilled;
      const take = Math.min(need, remaining);
      this._playedScratch.set(data.subarray(pos, pos + take), this._playedFilled);
      this._playedFilled += take;
      this._playedSinceOrigin += take;
      pos += take;
      remaining -= take;
      if (this._playedFilled === this.windowSize) {
        const endMs = this._originMs + (this._playedSinceOrigin * 1000) / this.sampleRate;
        const kind = classifyWindow(this._playedScratch, this.sampleRate);
        this.onWindow({ startMs: endMs - FRAME_MS, endMs, kind, durationMs: FRAME_MS });
        this._playedFilled = 0;
      }
    }
  }

  /** Appends PCM16 or Float32 audio received at `nowMs`. Returns false on queue overflow. */
  pushPcm(nowMs, pcm) {
    this.advance(nowMs);
    if (pcm.length === 0) return true;
    if (this._queuedSamples + pcm.length > this.maxQueueSamples) {
      this.overflow = true;
      return false;
    }
    let floats;
    if (pcm instanceof Float32Array) {
      floats = pcm;
    } else {
      floats = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / INT16_SCALE;
    }
    this._queue.push({ data: floats, offset: 0, length: floats.length });
    this._queuedSamples += floats.length;
    if (!this.playing && this._queuedSamples >= this.prebufferSamples) {
      this.playing = true;
      this._originMs = nowMs;
      this._playedSinceOrigin = 0;
    }
    return true;
  }

  /** Appends an already-classified frame (for WebRTC observation replay) received at `nowMs`. */
  pushClassified(nowMs, kind, durationMs = FRAME_MS) {
    this.advance(nowMs);
    const samples = Math.max(1, Math.round((durationMs * this.sampleRate) / 1000));
    if (this._queuedSamples + samples > this.maxQueueSamples) {
      this.overflow = true;
      return false;
    }
    this._queue.push({ kind, offset: 0, length: samples, durationMs });
    this._queuedSamples += samples;
    if (!this.playing && this._queuedSamples >= this.prebufferSamples) {
      this.playing = true;
      this._originMs = nowMs;
      this._playedSinceOrigin = 0;
    }
    return true;
  }

  /** Remote flush arrived at `nowMs`: advances playback to `nowMs`, then drops all queued audio. */
  flush(nowMs) {
    this.advance(nowMs);
    const droppedMs = (this._queuedSamples * 1000) / this.sampleRate;
    this.discardedMs += droppedMs;
    this._queue = [];
    this._queuedSamples = 0;
    this._playedFilled = 0;
    this.playing = false;
    return droppedMs;
  }
}

/**
 * Tracks a single interruption exchange and evaluates whether A stopped promptly, stayed absent,
 * and was followed by B's distinct reply.
 */
export class InterruptCall {
  constructor({
    sampleRate,
    prebufferMs = WS_PREBUFFER_MS,
    triggerPlayedMs = TRIGGER_PLAYED_MS,
    confirmQuietMs = CONFIRM_QUIET_MS,
    minReanswerMs = MIN_REANSWER_MS,
    answerAMs = ANSWER_A_MS,
  }) {
    this.sampleRate = sampleRate;
    this.triggerPlayedMs = triggerPlayedMs;
    this.confirmQuietMs = confirmQuietMs;
    this.minReanswerMs = minReanswerMs;
    this.answerAMs = answerAMs;

    this.speaker = new VirtualSpeaker({
      sampleRate,
      prebufferMs,
      onWindow: (win) => this._onPlayed(win),
    });

    this.aFirstPlayedMs = null;
    this.aLastPlayedMs = null;
    this.aPlayedMs = 0;
    this.aMaxGapBeforeTriggerMs = 0;

    this.triggerAtMs = null;
    this.interruptEndAtMs = null;
    this.queuedMsAtInterrupt = null;
    this.flushAtMs = null;
    this.flushDiscardedMs = 0;
    this.wireLastAAfterTriggerMs = null;

    this.lastAAfterTriggerMs = null;
    this.aStopConfirmedAtMs = null;
    this.staleAAfterStop = false;
    this.staleAAfterFlush = false;
    this.staleADuringB = false;

    this.bFirstPlayedMs = null;
    this.bPlayedMs = 0;
    this.otherPlayedMs = 0;
    this.lostPackets = 0;
    this.disconnectError = null;
  }

  /** True once reply A has played enough to trigger the interruption utterance B. */
  readyToInterrupt(nowMs) {
    this.speaker.advance(nowMs);
    return this.triggerAtMs === null && this.aPlayedMs >= this.triggerPlayedMs;
  }

  /** Called at the exact submission time of B's first voiced 20 ms microphone frame (`t0`). */
  markInterruptStart(nowMs) {
    if (this.triggerAtMs !== null) return;
    this.queuedMsAtInterrupt = this.speaker.queuedMs(nowMs);
    this.triggerAtMs = nowMs;
  }

  /** Called at the exact submission time of B's last voiced 20 ms microphone frame. */
  markInterruptEnd(nowMs) {
    if (this.interruptEndAtMs !== null) return;
    this.speaker.advance(nowMs);
    this.interruptEndAtMs = nowMs;
  }

  /** Feeds received PCM audio at `nowMs`. */
  hearPcm(nowMs, pcm) {
    if (this.triggerAtMs !== null && this._chunkHasA(pcm)) {
      this.wireLastAAfterTriggerMs = nowMs;
    }
    this.speaker.pushPcm(nowMs, pcm);
    this._checkConfirm(nowMs);
  }

  _chunkHasA(pcm) {
    const step = this.speaker.windowSize;
    if (pcm.length <= step) return classifyWindow(pcm, this.sampleRate) === 'A';
    for (let off = 0; off + step <= pcm.length; off += step) {
      if (classifyWindow(pcm.subarray(off, off + step), this.sampleRate) === 'A') return true;
    }
    return false;
  }

  /** Feeds an already-classified audio frame at `nowMs` (WebRTC observation replay). */
  hearClassified(nowMs, kind, durationMs = FRAME_MS) {
    if (this.triggerAtMs !== null && kind === 'A') {
      this.wireLastAAfterTriggerMs = nowMs;
    }
    this.speaker.pushClassified(nowMs, kind, durationMs);
    this._checkConfirm(nowMs);
  }

  /** Called when a genuine remote flush control message arrives at `nowMs`. */
  onRemoteFlush(nowMs) {
    const dropped = this.speaker.flush(nowMs);
    if (this.triggerAtMs !== null && this.flushAtMs === null) {
      this.flushAtMs = nowMs;
      this.flushDiscardedMs = dropped;
    }
    this._checkConfirm(nowMs);
  }

  /** Advances playback and stop-confirmation timer to `nowMs` even when no packets arrive. */
  tick(nowMs) {
    this.speaker.advance(nowMs);
    this._checkConfirm(nowMs);
  }

  /** True once A is confirmed stopped and enough of B's distinct reply has played. */
  isComplete(nowMs) {
    this.tick(nowMs);
    return (
      this.triggerAtMs !== null &&
      this.interruptEndAtMs !== null &&
      this.aStopConfirmedAtMs !== null &&
      this.bPlayedMs >= this.minReanswerMs
    );
  }

  _onPlayed(win) {
    if (win.kind === 'A') {
      if (this.aFirstPlayedMs === null) this.aFirstPlayedMs = win.startMs;
      if (this.triggerAtMs === null && this.aLastPlayedMs !== null) {
        const gap = win.startMs - this.aLastPlayedMs;
        if (gap > this.aMaxGapBeforeTriggerMs) this.aMaxGapBeforeTriggerMs = gap;
      }
      this.aLastPlayedMs = win.endMs;
      this.aPlayedMs += win.durationMs;

      if (this.triggerAtMs !== null && win.endMs > this.triggerAtMs) {
        if (this.aStopConfirmedAtMs !== null) this.staleAAfterStop = true;
        if (this.flushAtMs !== null && win.endMs > this.flushAtMs + FRAME_MS) this.staleAAfterFlush = true;
        if (this.bFirstPlayedMs !== null) this.staleADuringB = true;
        this.lastAAfterTriggerMs = win.endMs;
      }
    } else if (win.kind === 'B') {
      if (this.triggerAtMs !== null) {
        if (this.bFirstPlayedMs === null) this.bFirstPlayedMs = win.startMs;
        this.bPlayedMs += win.durationMs;
      }
    } else if (win.kind === 'other') {
      this.otherPlayedMs += win.durationMs;
    }
  }

  _effectiveT1() {
    if (this.triggerAtMs === null) return null;
    return this.lastAAfterTriggerMs !== null ? Math.max(this.triggerAtMs, this.lastAAfterTriggerMs) : this.triggerAtMs;
  }

  _checkConfirm(nowMs) {
    if (this.triggerAtMs === null || this.aStopConfirmedAtMs !== null) return;
    const t1 = this._effectiveT1();
    if (t1 !== null && nowMs - t1 >= this.confirmQuietMs) {
      this.aStopConfirmedAtMs = nowMs;
    }
  }

  /** Produces a diagnostic summary and pass/fail verdict for this call. */
  summary(nowMs) {
    this.tick(nowMs);
    const t1 = this._effectiveT1();
    const rawStopMs = this.triggerAtMs !== null && t1 !== null ? Math.max(0, t1 - this.triggerAtMs) : null;
    const wireStopMs =
      this.triggerAtMs !== null && this.wireLastAAfterTriggerMs !== null
        ? Math.max(0, this.wireLastAAfterTriggerMs - this.triggerAtMs)
        : this.triggerAtMs !== null
          ? 0
          : null;
    const flushMs = this.triggerAtMs !== null && this.flushAtMs !== null ? Math.max(0, this.flushAtMs - this.triggerAtMs) : null;
    const reanswerMs =
      this.bFirstPlayedMs !== null && this.interruptEndAtMs !== null ? Math.max(0, this.bFirstPlayedMs - this.interruptEndAtMs) : null;

    const aPlayingAtTrigger =
      this.triggerAtMs !== null &&
      this.aPlayedMs >= this.triggerPlayedMs &&
      this.aLastPlayedMs !== null &&
      this.triggerAtMs - this.aLastPlayedMs <= 250 &&
      this.aMaxGapBeforeTriggerMs <= 160;
    const naturalCompletion = this.aPlayedMs >= this.answerAMs - 400;
    const lateInterruption =
      this.triggerAtMs !== null &&
      this.interruptEndAtMs !== null &&
      t1 !== null &&
      t1 >= this.interruptEndAtMs &&
      !naturalCompletion;

    const reasons = [];
    if (this.disconnectError) reasons.push(`disconnect: ${this.disconnectError}`);
    if (this.speaker.overflow) reasons.push('playback queue overflow');
    if (this.lostPackets > 0) reasons.push(`lost ${this.lostPackets} packets`);
    if (this.triggerAtMs === null) {
      reasons.push(`reply A never reached ${this.triggerPlayedMs} ms of playback (played ${Math.round(this.aPlayedMs)} ms)`);
    } else {
      if (!aPlayingAtTrigger) reasons.push('reply A was not playing continuously at trigger');
      if (this.interruptEndAtMs === null) reasons.push('interrupting utterance B did not finish transmitting');
      if (naturalCompletion) reasons.push(`reply A played to near natural completion (${Math.round(this.aPlayedMs)} ms of ${this.answerAMs} ms)`);
      else if (lateInterruption) reasons.push(`late interruption: reply A stopped at ${Math.round(rawStopMs)} ms, after B ended`);
      if (this.aStopConfirmedAtMs === null) reasons.push(`reply A did not stay absent for ${this.confirmQuietMs} ms`);
      if (this.staleAAfterFlush) reasons.push('stale reply A audio played after remote flush');
      if (this.staleAAfterStop) reasons.push('stale reply A audio returned after stop confirmation');
      if (this.staleADuringB) reasons.push('stale reply A audio played during reply B');
      if (this.bPlayedMs < this.minReanswerMs) {
        reasons.push(`reply B playback too short (${Math.round(this.bPlayedMs)} ms, wanted >= ${this.minReanswerMs} ms)`);
      }
    }

    const interrupted =
      this.triggerAtMs !== null &&
      aPlayingAtTrigger &&
      !naturalCompletion &&
      !lateInterruption &&
      this.aStopConfirmedAtMs !== null &&
      !this.staleAAfterStop &&
      !this.staleAAfterFlush &&
      !this.staleADuringB;
    const reanswered = this.bPlayedMs >= this.minReanswerMs;

    return {
      attempted: this.triggerAtMs !== null,
      interrupted,
      late_interruption: lateInterruption,
      natural_completion: naturalCompletion,
      reanswered,
      stop_ms: interrupted ? rawStopMs : null,
      raw_stop_ms: rawStopMs,
      wire_stop_ms: wireStopMs,
      flush_ms: flushMs,
      queued_ms_at_interrupt: this.queuedMsAtInterrupt,
      reanswer_ms: reanswerMs,
      a_played_ms: Math.round(this.aPlayedMs),
      b_played_ms: Math.round(this.bPlayedMs),
      stale_a: this.staleAAfterStop || this.staleAAfterFlush || this.staleADuringB,
      lost: this.lostPackets,
      reasons,
    };
  }
}

/**
 * Replays recorded WebRTC (or trace) observations through `InterruptCall` so Blood, Python and
 * Node callers share identical scoring semantics.
 */
export function scoreObservations({
  sampleRate = 16000,
  prebufferMs = 0,
  triggerAtMs,
  interruptEndAtMs,
  frames = [],
  flushes = [],
  endAtMs,
  lostPackets = 0,
  disconnectError = null,
}) {
  const call = new InterruptCall({ sampleRate, prebufferMs });
  call.lostPackets = lostPackets;
  call.disconnectError = disconnectError;

  const events = [];
  if (triggerAtMs !== null && triggerAtMs !== undefined) events.push({ at: triggerAtMs, order: 1, type: 'start' });
  if (interruptEndAtMs !== null && interruptEndAtMs !== undefined) events.push({ at: interruptEndAtMs, order: 2, type: 'end' });
  for (const at of flushes) events.push({ at, order: 0, type: 'flush' });
  for (const f of frames) events.push({ at: f.at_ms, order: 0, type: 'frame', kind: f.kind, duration: f.duration_ms ?? FRAME_MS });
  events.sort((a, b) => a.at - b.at || a.order - b.order);

  for (const ev of events) {
    if (ev.type === 'frame') call.hearClassified(ev.at, ev.kind, ev.duration);
    else if (ev.type === 'flush') call.onRemoteFlush(ev.at);
    else if (ev.type === 'start') call.markInterruptStart(ev.at);
    else if (ev.type === 'end') call.markInterruptEnd(ev.at);
  }
  const finalAt = endAtMs ?? (events.length ? events[events.length - 1].at + CONFIRM_QUIET_MS : 0);
  return call.summary(finalAt);
}

/**
 * Aggregates per-call interruption summaries and fake AI audit stats into one trial row + failure reason.
 */
export function evaluateTrial(callSummaries, aiStats, expectedCalls, errors = []) {
  const attempted = callSummaries.filter((c) => c.attempted).length;
  const interrupted = callSummaries.filter((c) => c.interrupted).length;
  const reanswered = callSummaries.filter((c) => c.reanswered).length;
  const lateInterruptions = callSummaries.filter((c) => c.late_interruption).length;

  const stopValues = callSummaries.map((c) => c.stop_ms).filter(Number.isFinite);
  const wireValues = callSummaries.map((c) => c.wire_stop_ms).filter(Number.isFinite);
  const flushValues = callSummaries.map((c) => c.flush_ms).filter(Number.isFinite);
  const queuedValues = callSummaries.map((c) => c.queued_ms_at_interrupt).filter(Number.isFinite);
  const reanswerValues = callSummaries.map((c) => c.reanswer_ms).filter(Number.isFinite);

  const reasons = [...errors];
  if (callSummaries.length < expectedCalls) {
    reasons.push(`only ${callSummaries.length} of ${expectedCalls} calls reported`);
  }
  callSummaries.forEach((c, i) => {
    if (c.reasons.length) reasons.push(`call ${i}: ${c.reasons.join('; ')}`);
  });
  if (aiStats) {
    if ((aiStats.sttB ?? 0) < expectedCalls) {
      reasons.push(`fake STT received ${aiStats.sttB ?? 0} genuine B recordings, wanted >= ${expectedCalls}`);
    }
    if ((aiStats.llmB ?? 0) < expectedCalls) {
      reasons.push(`fake LLM received ${aiStats.llmB ?? 0} requests containing B transcript, wanted >= ${expectedCalls}`);
    }
  }

  return {
    attempted,
    interrupted,
    late_interruptions: lateInterruptions,
    reanswered,
    stop_ms: stopValues.length ? median(stopValues) : null,
    worst_stop_ms: stopValues.length ? Math.max(...stopValues) : null,
    wire_stop_ms: wireValues.length ? median(wireValues) : null,
    flush_ms: flushValues.length ? median(flushValues) : null,
    queued_ms_at_interrupt: queuedValues.length ? median(queuedValues) : null,
    reanswer_ms: reanswerValues.length ? median(reanswerValues) : null,
    calls_detail: callSummaries,
    ai_stats: aiStats ?? null,
    failed: reasons.length ? reasons.join('; ') : undefined,
  };
}
