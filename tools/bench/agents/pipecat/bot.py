"""The assistant on Pipecat: one FastAPI process and one pipeline for each call.

PORT and AI_URL are required. RTC=1 is for calls over Pipecat's SmallWebRTC transport and not over WebSocket. VAD=energy replaces the
neural detector. Only what these ask for is imported. What differs between Pipecat's versions is in `talk.py` and `raw.py`.
"""
import os
import sys

import numpy as np
import uvicorn
from fastapi import FastAPI
from loguru import logger
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams

from raw import Raw
from talk import talk, transport_params

RATE = 16000
SOUND = dict(audio_in_enabled=True, audio_out_enabled=True)

logger.remove()
logger.add(sys.stderr, level="WARNING")


class EnergyVAD(VADAnalyzer):
    """The cheapest detector there is."""

    def num_frames_required(self) -> int:
        return RATE // 50

    def voice_confidence(self, buffer: bytes) -> float:
        x = np.frombuffer(buffer, np.int16).astype(np.float32)
        return 1.0 if float(np.dot(x, x)) / len(x) > 180.0**2 else 0.0


def detector():
    if os.environ.get("VAD") == "energy":
        return EnergyVAD(sample_rate=RATE, params=VADParams(start_secs=0.1, stop_secs=0.6, min_volume=0.0))
    from pipecat.audio.vad.silero import SileroVADAnalyzer

    # Pipecat's own limit for the volume, which it smooths, would notice a voice later than the neural network does.
    volume = {"min_volume": 0.0} if "INTERRUPT" in os.environ else {}
    return SileroVADAnalyzer(params=VADParams(start_secs=0.1, stop_secs=0.6, **volume))


app = FastAPI()

if os.environ.get("RTC"):
    import aioice.ice
    from fastapi import BackgroundTasks
    from pipecat.transports.base_transport import TransportParams
    from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection
    from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport

    # aiortc would offer the addresses of the network cards, and both ends of every call are on this computer.
    aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]

    @app.post("/api/offer")
    async def offer(request: dict, later: BackgroundTasks):
        connection = SmallWebRTCConnection()
        await connection.initialize(sdp=request["sdp"], type=request["type"])
        params = TransportParams(**SOUND, **transport_params(detector))
        later.add_task(talk, SmallWebRTCTransport(webrtc_connection=connection, params=params), detector)
        return connection.get_answer()

else:
    from fastapi import WebSocket
    from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport

    @app.websocket("/ws")
    async def websocket(ws: WebSocket):
        await ws.accept()
        params = FastAPIWebsocketParams(**SOUND, serializer=Raw(), **transport_params(detector))
        await talk(FastAPIWebsocketTransport(ws, params), detector)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ["PORT"]), log_level="warning")
