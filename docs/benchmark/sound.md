# How the codecs are compared

The costs are in [performance.md](../performance.md), and every trial behind them in [trials/sound.jsonl](trials/sound.jsonl). This page says what each program did for them, and how good the result was. `tools/bench/codec` has all of it.

Every contestant is a small program around one library. It works on the same 5 seconds of an English voice from Windows, in pieces of 20 ms, again and again for 1.5 seconds, and tells how long its fastest round took by the clock. That isn't processor time, but all of them use one thread, and the fastest round met the fewest interruptions by other programs. Memory is what 200 encoders and decoders add, divided by 200.

## Quality

| Encode Opus, 16 kHz, 32 kbit/s | PESQ, 1 to 4.6 |
| --- | ---: |
| libopus 1.6.1, voice mode, complexity 0, 5 and 10 | 4.43, 4.51, 4.51 |
| libopus 1.4, CELT, complexity 5 and 10 | 4.01, 4.03 |
| libopus 1.6.1, CELT, complexity 0, 5 and 10 | 3.52, 3.46, 3.49 |
| **aortum** | **3.44** |

- **libopus is the better encoder.** Its voice mode uses SILK or both halves of Opus, which suits speech. Ours only writes CELT. The charts compare us with libopus's cheapest CELT, which is about as good. Its voice mode at complexity 10 takes 300 µs for 20 ms (300 to 301), against 17.4 (17.1 to 17.5) for the cheapest CELT and 20.0 (19.3 to 20.1) for ours.
- [trials/sound_quality.jsonl](trials/sound_quality.jsonl) has these scores and those of every other output.
- PESQ predicts how people rate speech. It was measured on one voice, so small differences mean nothing.

| Change the sample rate | At 7 kHz, down | Folded back, down | At 7 kHz, up | Images, up |
| --- | ---: | ---: | ---: | ---: |
| **aortum** | **−1.9 dB** | **−83 dB** | **−1.9 dB** | **−78 dB** |
| soxr, HQ | 0.0 dB | −137 dB | 0.0 dB | −133 dB |
| speexdsp, quality 4 | −0.4 dB | −88 dB | 0.0 dB | −93 dB |
| rubato, FFT | −6.2 dB | −139 dB | 0.0 dB | −135 dB |
| rubato, sinc | −0.2 dB | −136 dB | 0.0 dB | −132 dB |

- **soxr is better and as fast or faster.** Ours is a short filter, good enough for speech in calls but not for music. soxr's licence is the LGPL.

**Decoding is the same everywhere.** The difference to what libopus 1.6.1 decodes from the same packets was at least 107 dB below the sound for every decoder, except Pion 0.1.0 with SILK (55 dB). Our decoder passes the official test vectors. G.722 has to be the same bit for bit, and is.

## What to keep in mind

- **Pion's Opus only decodes**, so it has no number for memory: the others hold an encoder too.
- libopus was built as its CMake file does by default, with the SIMD code that it picks at run time, and without its neural networks, which are off by default.
- soxr and speexdsp have had no release since 2018 and 2022.
