"""`raw.py` for Pipecat 0.0, whose serializers give one payload and say which kind it is."""
from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame
from pipecat.serializers.base_serializer import FrameSerializer, FrameSerializerType


class Raw(FrameSerializer):
    type = FrameSerializerType.BINARY

    async def serialize(self, frame: Frame) -> str | bytes | None:
        return frame.audio if isinstance(frame, OutputAudioRawFrame) else None

    async def deserialize(self, data: str | bytes) -> Frame | None:
        return InputAudioRawFrame(audio=data, sample_rate=16000, num_channels=1) if isinstance(data, bytes) else None
