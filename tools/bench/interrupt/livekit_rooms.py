"""python livekit_rooms.py URL CALLS SECONDS : calls in rooms of a LiveKit server that interrupt the reply, each with LiveKit's own client.

The last line on stdout is JSON, see `score.mjs`. LiveKit's client smooths what it receives before we get it.
"""
import asyncio
import base64
import json
import logging
import os
import sys
import time

import numpy as np
from livekit import api, rtc

URL, CALLS, SECONDS = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
KEYS = (os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
SOUND = os.environ["BENCH_SOUND"]
RATE, FRAME, FRAME_S = 16000, 320, 0.02
INTERRUPT_AFTER_S, REST_S, QUIET_FRAMES = 0.8, 4.0, 3  # as in protocol.mjs
LOUD = 330.0

# It complains about every network card that can't reach the server.
logging.getLogger("livekit").setLevel(logging.CRITICAL)
mic = np.fromfile(os.path.join(SOUND, "mic.pcm"), np.int16).reshape(-1, FRAME)
with open(os.path.join(SOUND, "ask_frames.txt")) as f:
    ASK_FRAMES = int(f.read())
now = time.perf_counter


def microseconds():
    return round(now() * 1e6)


class Ear:
    """What was heard and when, and since when there is a voice."""

    def __init__(self):
        self.events, self.since = [], None

    async def listen(self, track):
        async for e in rtc.AudioStream(track, sample_rate=RATE, num_channels=1, frame_size_ms=20):
            pcm = np.frombuffer(e.frame.data, np.int16)
            self.events.append({"at_us": microseconds(), "pcm": base64.b64encode(pcm.tobytes()).decode()})
            x = pcm.astype(np.float64)
            if self.since is None and x.dot(x) / len(x) > LOUD**2:
                self.since = now()


async def call(i):
    end = now() + SECONDS
    ear, tasks, joined = Ear(), [], asyncio.Event()

    def subscribed(track, *_):
        tasks.append(asyncio.create_task(ear.listen(track)))
        joined.set()

    room = rtc.Room()
    room.on("track_subscribed", subscribed)
    grants = api.VideoGrants(room_join=True, room=f"call-{os.getpid()}-{i}")
    await room.connect(URL, api.AccessToken(*KEYS).with_identity("caller").with_grants(grants).to_jwt())
    source = rtc.AudioSource(RATE, 1, queue_size_ms=200)
    track = rtc.LocalAudioTrack.create_audio_track("mic", source)
    await room.local_participant.publish_track(track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
    # The assistant comes into the room after the caller, and would miss the first words.
    await asyncio.wait_for(joined.wait(), SECONDS)

    trace = {"rate": RATE, "live": True, "events": ear.events, "lost": 0}
    first, sent, at, last = now(), 0, 0, len(mic) - 1
    while now() < end:
        await asyncio.sleep(max(0, first + sent * FRAME_S - now()))
        if at == ASK_FRAMES:
            trace["trigger_us"] = microseconds()
        await source.capture_frame(rtc.AudioFrame(mic[at].tobytes(), RATE, 1, FRAME))
        sent += 1
        if at == last - QUIET_FRAMES:
            trace["said_us"] = microseconds()
            end = min(end, now() + REST_S)
        waits = at == ASK_FRAMES - 1 and not (ear.since is not None and now() >= ear.since + INTERRUPT_AFTER_S)
        if not waits and at < last:
            at += 1
    trace["over_us"] = microseconds()
    await room.disconnect()
    for task in tasks:
        task.cancel()
    return trace


async def main():
    print("ready", flush=True)
    calls = await asyncio.gather(*[call(i) for i in range(CALLS)])
    print(json.dumps({"calls": calls, "errors": []}), flush=True)


asyncio.run(main())
