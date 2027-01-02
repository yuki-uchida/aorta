"""`raw.py` for Pipecat 0.0, whose serializers give one payload and say which kind it is."""
import os

from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer, FrameSerializerType

try:
    from pipecat.frames.frames import InterruptionFrame
except ImportError:
    from pipecat.frames.frames import StartInterruptionFrame as InterruptionFrame

FLUSH_ENABLED = os.environ.get("INTERRUPT") == "1"


class Raw(FrameSerializer):
    type = FrameSerializerType.BINARY

    async def serialize(self, frame: Frame) -> str | bytes | None:
        if isinstance(frame, OutputAudioRawFrame):
            return frame.audio
        # 0.0.98 sends binary frames only; a 1-byte 0x00 frame cannot be valid 16-bit PCM.
        if FLUSH_ENABLED and isinstance(frame, InterruptionFrame):
            return b"\x00"
        return None

    async def deserialize(self, data: str | bytes) -> Frame | None:
        return InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1) if isinstance(data, bytes) else None
