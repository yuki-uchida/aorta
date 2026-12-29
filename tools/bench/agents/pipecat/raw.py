"""16-bit samples as they are over WebSocket, the cheapest format there is."""
from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer


class Raw(FrameSerializer):
    async def serialize(self, frame: Frame) -> list[str | bytes]:
        return [frame.audio] if isinstance(frame, OutputAudioRawFrame) else []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        return [InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1)] if isinstance(data, bytes) else []
