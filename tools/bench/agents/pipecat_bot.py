"""The assistant on Pipecat: one FastAPI process and one pipeline for each call.

PORT and AI_URL are required. RTC=1 is for calls over Pipecat's SmallWebRTC transport and not over WebSocket. VAD=energy replaces the
neural detector, and TURN=smart uses Pipecat's model for the end of a turn. Only what these ask for is imported.
"""
import os
import sys

import numpy as np
import uvicorn
from fastapi import FastAPI
from loguru import logger
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams
from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.serializers.base_serializer import FrameSerializer
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.openai.stt import OpenAISTTService
from pipecat.services.openai.tts import OpenAITTSService
from pipecat.turns.user_stop import SpeechTimeoutUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies

AI = dict(api_key="none", base_url=os.environ["AI_URL"])
RATE = 16000
SOUND = dict(audio_in_enabled=True, audio_out_enabled=True)

logger.remove()
logger.add(sys.stderr, level="WARNING")


class Raw(FrameSerializer):
    """16-bit samples as they are, the cheapest format there is."""

    async def serialize(self, frame: Frame) -> list[str | bytes]:
        return [frame.audio] if isinstance(frame, OutputAudioRawFrame) else []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        return [InputAudioRawFrame(audio=data, sample_rate=RATE, num_channels=1)] if isinstance(data, bytes) else []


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

    return SileroVADAnalyzer(params=VADParams(start_secs=0.1, stop_secs=0.6))


def turns():
    if os.environ.get("TURN") == "smart":
        return None
    return UserTurnStrategies(stop=[SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=0.0)])


async def talk(transport):
    stt = OpenAISTTService(**AI, settings=OpenAISTTService.Settings(model="whisper-1"))
    llm = OpenAILLMService(**AI, settings=OpenAILLMService.Settings(model="fake"))
    tts = OpenAITTSService(**AI, settings=OpenAITTSService.Settings(voice="alloy", model="tts-1"))
    context = LLMContext([{"role": "system", "content": "You take bookings. Be brief."}])
    pair = LLMContextAggregatorPair(context, user_params=LLMUserAggregatorParams(vad_analyzer=detector(), user_turn_strategies=turns()))
    pipeline = Pipeline([transport.input(), stt, pair.user(), llm, tts, transport.output(), pair.assistant()])
    worker = PipelineWorker(pipeline, params=PipelineParams(audio_in_sample_rate=RATE, audio_out_sample_rate=RATE), idle_timeout_secs=None)

    @transport.event_handler("on_client_disconnected")
    async def gone(_transport, _client):
        await worker.cancel()

    await PipelineRunner(handle_sigint=False).run(worker)


app = FastAPI()

if os.environ.get("RTC"):
    from fastapi import BackgroundTasks
    from pipecat.transports.base_transport import TransportParams
    from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection
    from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport

    @app.post("/api/offer")
    async def offer(request: dict, later: BackgroundTasks):
        connection = SmallWebRTCConnection()
        await connection.initialize(sdp=request["sdp"], type=request["type"])
        later.add_task(talk, SmallWebRTCTransport(webrtc_connection=connection, params=TransportParams(**SOUND)))
        return connection.get_answer()

else:
    from fastapi import WebSocket
    from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport

    @app.websocket("/ws")
    async def websocket(ws: WebSocket):
        await ws.accept()
        await talk(FastAPIWebsocketTransport(ws, FastAPIWebsocketParams(**SOUND, serializer=Raw())))


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ["PORT"]), log_level="warning")
