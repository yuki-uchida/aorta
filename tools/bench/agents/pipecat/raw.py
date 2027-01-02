"""16-bit samples as they are over WebSocket, the cheapest format there is. With INTERRUPT=1 the caller is told to drop what it stored."""
import os

from pipecat.frames.frames import Frame, InputAudioRawFrame, InterruptionFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer

FLUSH = ['{"type":"flush"}'] if os.environ.get("INTERRUPT") else []


class Raw(FrameSerializer):
    async def serialize(self, frame: Frame) -> list[str | bytes]:
        if isinstance(frame, InterruptionFrame):
            return FLUSH
        return [frame.audio] if isinstance(frame, OutputAudioRawFrame) else []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        return [InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1)] if isinstance(data, bytes) else []
