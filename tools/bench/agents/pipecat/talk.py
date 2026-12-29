"""One call: the pipeline from the transport to the three services and back."""
import os

from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.openai.stt import OpenAISTTService
from pipecat.services.openai.tts import OpenAITTSService
from pipecat.turns.user_stop import SpeechTimeoutUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies

AI = dict(api_key="none", base_url=os.environ["AI_URL"])


def transport_params(detector) -> dict:
    """What the transport of this version needs besides audio in and out."""
    return {}


async def talk(transport, detector):
    stt = OpenAISTTService(**AI, settings=OpenAISTTService.Settings(model="whisper-1"))
    llm = OpenAILLMService(**AI, settings=OpenAILLMService.Settings(model="fake"))
    tts = OpenAITTSService(**AI, settings=OpenAITTSService.Settings(voice="alloy", model="tts-1"))
    context = LLMContext([{"role": "system", "content": "You take bookings. Be brief."}])
    turns = UserTurnStrategies(stop=[SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=0.0)])
    pair = LLMContextAggregatorPair(context, user_params=LLMUserAggregatorParams(vad_analyzer=detector(), user_turn_strategies=turns))
    pipeline = Pipeline([transport.input(), stt, pair.user(), llm, tts, transport.output(), pair.assistant()])
    worker = PipelineWorker(pipeline, params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=16000), idle_timeout_secs=None)

    @transport.event_handler("on_client_disconnected")
    async def gone(_transport, _client):
        await worker.cancel()

    await PipelineRunner(handle_sigint=False).run(worker)
