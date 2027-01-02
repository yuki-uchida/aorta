"""python packets.py FOLDER : encodes interrupt_a.pcm, interrupt_b.pcm and interrupt_silence.pcm
with libopus (48 kHz, mono, 32 kbit/s, 20 ms, FEC) for the reactive WebRTC interruption caller.

Each .opus_packets file holds [u16_le len][payload] repeated for each 20 ms frame.
"""
import os
import struct
import sys

import av
import numpy as np

folder = sys.argv[1]
FRAME = 320


def encode_segment(pcm: np.ndarray, lead_silence: np.ndarray | None = None) -> list[bytes]:
    encoder = av.CodecContext.create("libopus", "w")
    encoder.sample_rate, encoder.layout, encoder.format, encoder.bit_rate = 48000, "mono", "s16", 32000
    encoder.options = {"application": "voip", "frame_duration": "20", "fec": "1", "packet_loss": "0", "vbr": "on"}
    encoder.open()
    resampler = av.AudioResampler("s16", "mono", 48000, frame_size=960)
    lead_frames = 0
    parts = []
    if lead_silence is not None and len(lead_silence) > 0:
        lead_frames = len(lead_silence) // FRAME
        parts.append(lead_silence)
    parts.append(pcm)
    # Tail padding so resampler and Opus lookahead flush the final frames cleanly.
    parts.append(np.zeros(3200, dtype=np.int16))
    joined = np.concatenate(parts)
    sound = av.AudioFrame.from_ndarray(joined[None, :], "s16", "mono")
    sound.sample_rate = 16000
    packets = [bytes(p) for frame in resampler.resample(sound) for p in encoder.encode(frame)]
    want = len(pcm) // FRAME
    return packets[lead_frames : lead_frames + want]


def write_packets(path: str, packets: list[bytes]) -> None:
    with open(path, "wb") as f:
        for packet in packets:
            f.write(struct.pack("<H", len(packet)) + packet)


silence = np.fromfile(os.path.join(folder, "interrupt_silence.pcm"), np.int16)
for name in ("interrupt_a", "interrupt_b", "interrupt_silence"):
    pcm = np.fromfile(os.path.join(folder, f"{name}.pcm"), np.int16)
    lead = silence if name != "interrupt_silence" else None
    write_packets(os.path.join(folder, f"{name}.opus_packets"), encode_segment(pcm, lead))
