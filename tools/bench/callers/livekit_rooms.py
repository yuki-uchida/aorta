"""python livekit_rooms.py URL CALLS SECONDS : calls in rooms of a LiveKit server, each with LiveKit's own client. The last line on stdout is JSON."""
import asyncio
import json
import logging
import os
import statistics
import sys
import time

import numpy as np
from livekit import api, rtc

URL, CALLS, SECONDS = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
KEYS = (os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
SOUND = os.path.join(os.environ["BENCH_WORK"], "sound")
RATE, FRAME, FRAME_S = 16000, 320, 0.02
CONNECT_S = 1.5
VOICE = 200.0

# It complains about every network card that can't reach the server.
logging.getLogger("livekit").setLevel(logging.CRITICAL)
mic = np.fromfile(os.path.join(SOUND, "mic.pcm"), np.int16).reshape(-1, FRAME)
with open(os.path.join(SOUND, "ask_frames.txt")) as f:
    ASK_FRAMES = int(f.read())
now = time.perf_counter


class Turns:
    """How long after each question the answer began, and how much of it came."""

    def __init__(self):
        self.asked = self.answered = 0
        self.ended = None
        self.late_ms, self.heard_ms = [], 0

    def question_ends(self):
        self.asked += 1
        self.ended = now()

    def hears(self, pcm):
        x = pcm.astype(np.float64)
        if x.dot(x) / len(x) <= VOICE**2:
            return
        self.heard_ms += 20
        if self.ended is not None:
            self.answered += 1
            self.late_ms.append((now() - self.ended) * 1000)
            self.ended = None


async def listen(turns, track):
    async for e in rtc.AudioStream(track, sample_rate=48000, num_channels=1, frame_size_ms=20):
        turns.hears(np.frombuffer(e.frame.data, np.int16))


async def call(i, begin, end):
    turns, tasks = Turns(), []
    await asyncio.sleep(max(0, begin - CONNECT_S - now()))
    room = rtc.Room()
    room.on("track_subscribed", lambda track, *_: tasks.append(asyncio.create_task(listen(turns, track))))
    grants = api.VideoGrants(room_join=True, room=f"call-{os.getpid()}-{i}")
    await room.connect(URL, api.AccessToken(*KEYS).with_identity("caller").with_grants(grants).to_jwt())
    source = rtc.AudioSource(RATE, 1, queue_size_ms=200)
    track = rtc.LocalAudioTrack.create_audio_track("mic", source)
    await room.local_participant.publish_track(track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
    first, sent = max(begin, now()), 0
    while now() < end:
        await asyncio.sleep(max(0, first + sent * FRAME_S - now()))
        at = sent % len(mic)
        await source.capture_frame(rtc.AudioFrame(mic[at].tobytes(), RATE, 1, FRAME))
        sent += 1
        if at == ASK_FRAMES - 1:
            turns.question_ends()
    await room.disconnect()
    for task in tasks:
        task.cancel()
    return turns


async def main():
    start = now()
    print("ready", flush=True)
    period = len(mic) * FRAME_S
    calls = await asyncio.gather(*[call(i, start + CONNECT_S + i * period / CALLS, start + CONNECT_S + SECONDS) for i in range(CALLS)])
    late = [ms for c in calls for ms in c.late_ms]
    print(json.dumps({
        "asked": sum(c.asked for c in calls),
        "answered": sum(c.answered for c in calls),
        "heard_ms": sum(c.heard_ms for c in calls),
        "late_ms": statistics.median(late) if late else None,
        "worst_ms": max(late, default=0),
        "errors": [],
    }), flush=True)


asyncio.run(main())
