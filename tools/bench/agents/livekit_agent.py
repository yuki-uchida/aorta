"""The assistant on LiveKit Agents. IDLE_PROCESSES says how many jobs wait ready for a call, and defaults to LiveKit's own number."""
import logging
import os

from livekit.agents import Agent, AgentServer, AgentSession, JobContext, cli, inference
from livekit.plugins import openai

AI = dict(api_key="none", base_url=os.environ["AI_URL"])
idle = os.environ.get("IDLE_PROCESSES")

# Its WebRTC library complains about every network card that can't reach the server.
logging.getLogger("livekit").setLevel(logging.ERROR)
logging.getLogger("livekit.agents").setLevel(logging.INFO)
# It tells its server how busy the whole computer is, and gets no calls when other programs keep it busy.
server = AgentServer(load_fnc=lambda: 0.0, port=18301, host="127.0.0.1", **({"num_idle_processes": int(idle)} if idle else {}))


@server.rtc_session()
async def talk(ctx: JobContext) -> None:
    session = AgentSession(
        stt=openai.STT(model="whisper-1", **AI),
        llm=openai.LLM(model="fake", **AI),
        tts=openai.TTS(model="tts-1", voice="alloy", response_format="pcm", **AI),
        vad=inference.VAD(model="silero", min_silence_duration=0.55),
        turn_handling={
            "turn_detection": "vad",
            "endpointing": {"min_delay": 0.05, "max_delay": 0.05},
            "interruption": {"mode": "vad"},
            "preemptive_generation": {"enabled": False},
        },
    )
    await session.start(agent=Agent(instructions="You take bookings. Be brief."), room=ctx.room, record=False)


if __name__ == "__main__":
    cli.run_app(server)
