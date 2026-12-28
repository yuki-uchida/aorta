"""python packets.py FOLDER : encodes mic.pcm with libopus as a browser does: 48 kHz, one channel, 32 kbit/s, 20 ms, with FEC.

mic.opus_packets holds the number of the question's last packet, then each packet after its length. Numbers are 16 bits, little endian.
"""
import os
import struct
import sys

import av
import numpy as np

folder = sys.argv[1]
pcm = np.fromfile(os.path.join(folder, "mic.pcm"), np.int16)
with open(os.path.join(folder, "ask_frames.txt")) as f:
    question = int(f.read()) - 1

encoder = av.CodecContext.create("libopus", "w")
encoder.sample_rate, encoder.layout, encoder.format, encoder.bit_rate = 48000, "mono", "s16", 32000
encoder.options = {"application": "voip", "frame_duration": "20", "fec": "1", "packet_loss": "0", "vbr": "on"}
encoder.open()
resampler = av.AudioResampler("s16", "mono", 48000, frame_size=960)
# The start again, because the resampler and the encoder hold some frames back.
sound = av.AudioFrame.from_ndarray(np.concatenate([pcm, pcm[:3200]])[None, :], "s16", "mono")
sound.sample_rate = 16000
packets = [bytes(p) for frame in resampler.resample(sound) for p in encoder.encode(frame)][: len(pcm) // 320]

with open(os.path.join(folder, "mic.opus_packets"), "wb") as f:
    f.write(struct.pack("<H", question))
    for packet in packets:
        f.write(struct.pack("<H", len(packet)) + packet)
