"""`session.py` for LiveKit Agents 1.3: the detector is a plugin that a job loads ahead, and the settings are plain arguments."""
import os

from livekit.agents import AgentServer, AgentSession, JobContext
from livekit.plugins import openai, silero

AI = dict(api_key="none", base_url=os.environ["AI_URL"])


def load(proc) -> None:
    proc.userdata["vad"] = silero.VAD.load(min_silence_duration=0.55)


def prepare(server: AgentServer) -> None:
    server.setup_fnc = load


def session_of(ctx: JobContext) -> AgentSession:
    extra = (
        {"min_interruption_duration": 0.1, "min_interruption_words": 0}
        if os.environ.get("INTERRUPT") == "1"
        else {}
    )
    return AgentSession(
        stt=openai.STT(model="whisper-1", **AI),
        llm=openai.LLM(model="fake", **AI),
        tts=openai.TTS(model="tts-1", voice="alloy", response_format="pcm", **AI),
        vad=ctx.proc.userdata["vad"],
        turn_detection="vad",
        min_endpointing_delay=0.05,
        max_endpointing_delay=0.05,
        preemptive_generation=False,
        **extra,
    )
