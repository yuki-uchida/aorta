"""The assistant on LiveKit Agents. IDLE_PROCESSES says how many jobs wait ready for a call, and defaults to LiveKit's own number.

What differs between its versions is in `session.py`.
"""
import logging
import os

from livekit.agents import Agent, AgentServer, JobContext, cli

from session import prepare, session_of

idle = os.environ.get("IDLE_PROCESSES")

# Its WebRTC library complains about every network card that can't reach the server.
logging.getLogger("livekit").setLevel(logging.ERROR)
logging.getLogger("livekit.agents").setLevel(logging.INFO)
# It tells its server how busy the whole computer is, and gets no calls when other programs keep it busy.
server = AgentServer(load_fnc=lambda: 0.0, port=18301, host="127.0.0.1", **({"num_idle_processes": int(idle)} if idle else {}))
prepare(server)


@server.rtc_session()
async def talk(ctx: JobContext) -> None:
    await session_of(ctx).start(agent=Agent(instructions="You take bookings. Be brief."), room=ctx.room, record=False)


if __name__ == "__main__":
    cli.run_app(server)
