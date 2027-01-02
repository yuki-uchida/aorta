"""python livekit_rooms.py URL CALLS SECONDS : reactive interruption caller for LiveKit Agents.

Emits per-call decoded audio observation traces in JSON on the last stdout line so Node's
shared scorer.mjs scores LiveKit identically to aortum and Pipecat.
"""
import asyncio
import json
import logging
import math
import os
import sys
import time

import numpy as np
from livekit import api, rtc

URL, CALLS, SECONDS = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
KEYS = (os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
SOUND = os.environ["BENCH_SOUND"]
RATE_IN, FRAME_IN, FRAME_S = 16000, 320, 0.02
RATE_OUT = 48000
PRE_FRAMES = 50
TRIGGER_A_FRAMES = 40  # 800 ms of A played
MIN_B_FRAMES = 40      # 800 ms of B played
CONFIRM_QUIET_S = 0.2
ANSWER_A_HZ = 700.0
ANSWER_B_HZ = 1300.0
CONNECT_S = 1.5

logging.getLogger("livekit").setLevel(logging.CRITICAL)
a_frames = np.fromfile(os.path.join(SOUND, "interrupt_a.pcm"), np.int16).reshape(-1, FRAME_IN)
b_frames = np.fromfile(os.path.join(SOUND, "interrupt_b.pcm"), np.int16).reshape(-1, FRAME_IN)
quiet = np.fromfile(os.path.join(SOUND, "interrupt_silence.pcm"), np.int16).reshape(-1, FRAME_IN)[0]
now = time.perf_counter


def goertzel_power(samples: np.ndarray, freq_hz: float, sample_rate: int) -> float:
    n = len(samples)
    if n == 0:
        return 0.0
    coeff = 2.0 * math.cos(2.0 * math.pi * freq_hz / sample_rate)
    s1 = s2 = 0.0
    for x in samples:
        s0 = float(x) + coeff * s1 - s2
        s2, s1 = s1, s0
    power = s1 * s1 + s2 * s2 - coeff * s1 * s2
    return (2.0 * power) / (n * n)


def classify(pcm16: np.ndarray, sample_rate: int) -> str:
    if len(pcm16) == 0:
        return "quiet"
    x = pcm16.astype(np.float64) / 32768.0
    if math.sqrt(float(np.dot(x, x)) / len(x)) < 0.01:
        return "quiet"
    pa = goertzel_power(x, ANSWER_A_HZ, sample_rate)
    pb = goertzel_power(x, ANSWER_B_HZ, sample_rate)
    if pa > 2e-3 and pa > pb * 4.0:
        return "A"
    if pb > 2e-3 and pb > pa * 4.0:
        return "B"
    return "other"


class Trace:
    def __init__(self, origin: float):
        self.origin = origin
        self.frames = []
        self.a_count = 0
        self.b_count = 0
        self.last_a_s = None
        self.trigger_s = None
        self.interrupt_end_s = None
        self.error = None

    def hear(self, pcm16: np.ndarray):
        ts = now()
        kind = classify(pcm16, RATE_OUT)
        self.frames.append({"at_ms": (ts - self.origin) * 1000.0, "kind": kind, "duration_ms": 20})
        if kind == "A":
            self.a_count += 1
            self.last_a_s = ts
        elif kind == "B" and self.trigger_s is not None:
            self.b_count += 1

    def ready_to_interrupt(self) -> bool:
        return self.trigger_s is None and self.a_count >= TRIGGER_A_FRAMES

    def is_complete(self, ts: float) -> bool:
        if self.trigger_s is None or self.interrupt_end_s is None:
            return False
        t1 = self.last_a_s if (self.last_a_s is not None and self.last_a_s > self.trigger_s) else self.trigger_s
        return (ts - t1) >= CONFIRM_QUIET_S and self.b_count >= MIN_B_FRAMES

    def to_dict(self, end_s: float) -> dict:
        return {
            "trigger_ms": None if self.trigger_s is None else (self.trigger_s - self.origin) * 1000.0,
            "interrupt_end_ms": None if self.interrupt_end_s is None else (self.interrupt_end_s - self.origin) * 1000.0,
            "end_ms": (end_s - self.origin) * 1000.0,
            "frames": self.frames,
            "lost": 0,
            "error": self.error,
        }


async def listen(trace: Trace, track):
    async for e in rtc.AudioStream(track, sample_rate=RATE_OUT, num_channels=1, frame_size_ms=20):
        trace.hear(np.frombuffer(e.frame.data, np.int16))


async def call(i: int, deadline: float) -> dict:
    origin = now()
    trace, tasks = Trace(origin), []
    room = rtc.Room()
    room.on("track_subscribed", lambda track, *_: tasks.append(asyncio.create_task(listen(trace, track))))
    grants = api.VideoGrants(room_join=True, room=f"interrupt-{os.getpid()}-{i}")
    await room.connect(URL, api.AccessToken(*KEYS).with_identity("caller").with_grants(grants).to_jwt())
    source = rtc.AudioSource(RATE_IN, 1, queue_size_ms=200)
    track = rtc.LocalAudioTrack.create_audio_track("mic", source)
    await room.local_participant.publish_track(track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))

    first, sent = now(), 0
    phase, idx = "pre", 0
    while now() < deadline and not trace.is_complete(now()):
        await asyncio.sleep(max(0.0, first + sent * FRAME_S - now()))
        ts = now()
        frame = quiet
        if phase == "pre":
            if idx >= PRE_FRAMES:
                phase, idx = "sendA", 0
            else:
                idx += 1
        if phase == "sendA":
            if idx < len(a_frames):
                frame = a_frames[idx]
                idx += 1
            else:
                phase, idx = "waitA", 0
        if phase == "waitA" and trace.ready_to_interrupt():
            phase, idx = "sendB", 0
        if phase == "sendB":
            if idx < len(b_frames):
                frame = b_frames[idx]
                if idx == 0:
                    trace.trigger_s = ts
                idx += 1
                if idx == len(b_frames):
                    trace.interrupt_end_s = ts
            else:
                phase, idx = "waitB", 0
        await source.capture_frame(rtc.AudioFrame(frame.tobytes(), RATE_IN, 1, FRAME_IN))
        sent += 1

    end_s = now()
    await room.disconnect()
    for task in tasks:
        task.cancel()
    return trace.to_dict(end_s)


async def main():
    print("ready", flush=True)
    deadline = now() + CONNECT_S + SECONDS
    traces = await asyncio.gather(*[call(i, deadline) for i in range(CALLS)])
    print(json.dumps({"traces": traces, "errors": [t["error"] for t in traces if t["error"]]}), flush=True)


asyncio.run(main())
