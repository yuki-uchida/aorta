"""`raw.py` for Pipecat before a serializer could give several payloads for one frame."""
import os

from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer

try:
    from pipecat.frames.frames import InterruptionFrame
except ImportError:
    from pipecat.frames.frames import StartInterruptionFrame as InterruptionFrame

FLUSH_ENABLED = os.environ.get("INTERRUPT") == "1"


class Raw(FrameSerializer):
    async def serialize(self, frame: Frame) -> str | bytes | None:
        if isinstance(frame, OutputAudioRawFrame):
            return frame.audio
        if FLUSH_ENABLED and isinstance(frame, InterruptionFrame):
            return '{"type":"flush"}'
        return None

    async def deserialize(self, data: str | bytes) -> Frame | None:
        return InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1) if isinstance(data, bytes) else None
