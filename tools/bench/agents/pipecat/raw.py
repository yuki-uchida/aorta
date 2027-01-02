"""16-bit samples as they are over WebSocket, the cheapest format there is."""
import os

from pipecat.frames.frames import Frame, InputAudioRawFrame, InterruptionFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer

FLUSH_ENABLED = os.environ.get("INTERRUPT") == "1"


class Raw(FrameSerializer):
    async def serialize(self, frame: Frame) -> list[str | bytes]:
        if isinstance(frame, OutputAudioRawFrame):
            return [frame.audio]
        if FLUSH_ENABLED and isinstance(frame, InterruptionFrame):
            return ['{"type":"flush"}']
        return []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        return [InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1)] if isinstance(data, bytes) else []
