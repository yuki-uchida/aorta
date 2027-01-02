"""The voice session of one call."""
import os

from livekit.agents import AgentServer, AgentSession, JobContext, inference
from livekit.plugins import openai

AI = dict(api_key="none", base_url=os.environ["AI_URL"])


def prepare(server: AgentServer) -> None:
    """What a job loads before it gets a call. This version loads its detector itself."""


def session_of(ctx: JobContext) -> AgentSession:
    interruption = (
        {"enabled": True, "mode": "vad", "min_duration": 0.1, "min_words": 0}
        if os.environ.get("INTERRUPT") == "1"
        else {"mode": "vad"}
    )
    return AgentSession(
        stt=openai.STT(model="whisper-1", **AI),
        llm=openai.LLM(model="fake", **AI),
        tts=openai.TTS(model="tts-1", voice="alloy", response_format="pcm", **AI),
        vad=inference.VAD(model="silero", min_silence_duration=0.55),
        turn_handling={
            "turn_detection": "vad",
            "endpointing": {"min_delay": 0.05, "max_delay": 0.05},
            "interruption": interruption,
            "preemptive_generation": {"enabled": False},
        },
    )
