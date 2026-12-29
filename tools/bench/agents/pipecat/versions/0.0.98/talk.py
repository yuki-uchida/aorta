"""`talk.py` for Pipecat 0.0.98: the transport has the detector, a task runs the pipeline, and services take plain arguments."""
import os

from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.openai.stt import OpenAISTTService
from pipecat.services.openai.tts import OpenAITTSService

AI = dict(api_key="none", base_url=os.environ["AI_URL"])


def transport_params(detector) -> dict:
    return {"vad_analyzer": detector()}


async def talk(transport, detector):
    stt = OpenAISTTService(**AI, model="whisper-1")
    llm = OpenAILLMService(**AI, model="fake")
    tts = OpenAITTSService(**AI, voice="alloy", model="tts-1")
    context = LLMContext([{"role": "system", "content": "You take bookings. Be brief."}])
    # The turn ends with the detector's silence, as in the newer versions, with little wait after it. This version loops while
    # it waits, so that no wait at all would keep a processor busy.
    pair = LLMContextAggregatorPair(context, user_params=LLMUserAggregatorParams(aggregation_timeout=0.05))
    pipeline = Pipeline([transport.input(), stt, pair.user(), llm, tts, transport.output(), pair.assistant()])
    task = PipelineTask(pipeline, params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=16000), idle_timeout_secs=None)

    @transport.event_handler("on_client_disconnected")
    async def gone(_transport, _client):
        await task.cancel()

    await PipelineRunner(handle_sigint=False).run(task)
