"""python -I quality.py BENCH_WORK/codec FILE [NAME...] : how right and how good each contestant's output is.

Writes one line of JSON per contestant and work to FILE, and `wrong` with the reason where the output is wrong.
The jobs come from `jobs.json` in the work folder (see `quality.mjs`). Needs numpy and pesq.
"""
import json
import os
import subprocess
import sys

import numpy as np
from pesq import pesq

codec, out_file = sys.argv[1], sys.argv[2]
with open(os.path.join(codec, "jobs.json")) as f:
    jobs = json.load(f)
data = os.path.join(codec, "data")
tmp = os.path.join(codec, "tmp")
os.makedirs(tmp, exist_ok=True)


def run(job, does, source, target):
    subprocess.run([job["exe"], does, source, target], check=True, env={**os.environ, **job["env"]})


def floats(path):
    return np.fromfile(path, "<f4").astype(np.float64)


def db(x):
    return 10 * np.log10(max(x, 1e-20))


def aligned(reference, heard):
    """`heard` moved onto `reference`, also by a part of a sample, as far as a resampler or a codec delays it."""
    n = min(len(reference), len(heard))
    size = 1 << int(np.ceil(np.log2(2 * n)))
    spectrum = np.fft.rfft(heard[:n], size)
    corr = np.fft.irfft(spectrum * np.conj(np.fft.rfft(reference[:n], size)), size)
    lag = max(range(-100, 800), key=lambda k: corr[k % size])
    turn = 2j * np.pi * np.arange(len(spectrum)) / size
    best = None
    for part in np.arange(-24, 25) / 48:
        moved = np.fft.irfft(spectrum * np.exp(turn * (lag + part)), size)[:n]
        error = np.sum((moved[800:-800] - reference[800:n - 800]) ** 2)
        if best is None or error < best[0]:
            best = (error, lag + part, moved)
    return best[2][800:-800], reference[800:n - 800], best[1]


def measures(reference, heard):
    moved, wanted, delay = aligned(reference, heard)
    snr = db(np.sum(wanted**2) / max(np.sum((moved - wanted) ** 2), 1e-20))
    frames = []
    for at in range(0, len(wanted) - 320, 320):
        power = np.mean(wanted[at:at + 320] ** 2)
        if db(power) > -50:
            frames.append(np.clip(db(power / max(np.mean((moved[at:at + 320] - wanted[at:at + 320]) ** 2), 1e-20)), -10, 35))
    return {
        "snr_db": round(snr, 2),
        "segmental_snr_db": round(float(np.mean(frames)), 2),
        "pesq_wb": round(pesq(16000, wanted.astype(np.float32), moved.astype(np.float32), "wb"), 3),
        "delay_samples": round(delay, 2),
    }


def opus_decode(job):
    source = job["input"]
    pcm, reference = os.path.join(tmp, "heard.f32"), os.path.join(tmp, "reference.f32")
    run(job, "opus_decode", source, pcm)
    run(jobs["reference_decoder"], "opus_decode", source, reference)
    heard, wanted = floats(pcm), floats(reference)
    if len(heard) != len(wanted):
        return {"wrong": f"{len(heard)} samples, not {len(wanted)}"}
    row = measures(wanted, heard)
    row["same_bytes"] = bool(np.array_equal(heard, wanted))
    # Against libopus at the same 16 kHz. A build that goes through 48 kHz has another filter on the way.
    if row["snr_db"] < 20:
        row["wrong"] = f"only {row['snr_db']} dB from what libopus decodes"
    return row


def opus_encode(job):
    packets, pcm = os.path.join(tmp, "packets.opk"), os.path.join(tmp, "heard.f32")
    speech = os.path.join(data, "speech16.f32")
    run(job, "opus_encode", speech, packets)
    run(jobs["reference_decoder"], "opus_decode", packets, pcm)
    original, heard = floats(speech), floats(pcm)
    row = measures(original, heard)
    blob = open(packets, "rb").read()
    sizes, at = [], 0
    while at < len(blob):
        sizes.append(blob[at] | blob[at + 1] << 8)
        at += 2 + sizes[-1]
    row["packet_bytes"] = round(float(np.mean(sizes)), 2)
    if len(sizes) != len(original) // 320 or len(heard) != len(original):
        row["wrong"] = f"{len(sizes)} packets, {len(heard)} samples"
    elif set(sizes) != {80}:
        row["wrong"] = f"packets of {sorted(set(sizes))} bytes"
    return row


def tone(rate, hz):
    return (0.5 * np.sin(2 * np.pi * hz * np.arange(rate * 6 // 10) / rate)).astype("<f4")


def fit(y, rate, hz):
    """The amplitude of the tone of `hz` in `y`, and the power of everything else."""
    t = np.arange(len(y)) / rate
    basis = np.stack([np.sin(2 * np.pi * hz * t), np.cos(2 * np.pi * hz * t)], 1)
    weights = np.linalg.lstsq(basis, y, rcond=None)[0]
    return float(np.hypot(*weights)), float(np.mean((y - basis @ weights) ** 2))


def resample(job, work):
    down = work == "resample_down"
    rate_in, rate_out = (48000, 16000) if down else (16000, 48000)

    def through(hz):
        source, target = os.path.join(tmp, "tone.f32"), os.path.join(tmp, "resampled.f32")
        tone(rate_in, hz).tofile(source)
        run(job, work, source, target)
        y = floats(target)
        if len(y) < rate_out // 2:
            raise ValueError(f"{len(y)} samples from 0.6 s")
        return y[rate_out // 10: rate_out // 2]  # past the start, before the end that a delay leaves out

    gains, images = {}, []
    for hz in [100, *range(250, 7001, 250)]:
        amplitude, rest = fit(through(hz), rate_out, hz)
        gains[hz] = 20 * np.log10(amplitude / 0.5)
        images.append(db(rest / 0.125))
    row = {"ripple_db": round(max(gains.values()) - min(gains.values()), 4), "gain_7000_db": round(gains[7000], 3)}
    if down:
        folded = [db(np.mean(through(hz) ** 2) / 0.125) for hz in [9000, 9500, 10000, *range(11000, 23001, 1000), 23500]]
        row["alias_db"] = round(max(folded), 1)
    else:
        # Of a tone below 7 kHz, everything that isn't the tone: images at 9 kHz and above, and noise.
        row["alias_db"] = round(max(images), 1)
    if abs(gains[1000]) > 0.5:
        row["wrong"] = f"gain {gains[1000]:.2f} dB at 1 kHz"
    return row


def g722(job, work):
    source = job["input"]
    mine, theirs = os.path.join(tmp, "g722.out"), os.path.join(tmp, "g722.ref")
    run(job, work, source, mine)
    run(jobs["reference_g722"], work, source, theirs)
    if open(mine, "rb").read() == open(theirs, "rb").read():
        return {"same_bytes": True}
    return {"same_bytes": False, "wrong": "not the bytes that spandsp makes"}


with open(out_file, "a") as out:
    for job in jobs["jobs"]:
        if len(sys.argv) > 3 and job["name"] not in sys.argv[3:]:
            continue
        work = job["work"]
        try:
            if work.startswith("opus_decode"):
                row = opus_decode(job)
            elif work == "opus_encode":
                row = opus_encode(job)
            elif work.startswith("resample"):
                row = resample(job, work)
            else:
                row = g722(job, work)
        except Exception as error:
            row = {"wrong": str(error)}
        line = json.dumps({"server": job["name"], "work": work, "build": job["build"], **row})
        print(line, flush=True)
        out.write(line + "\n")
