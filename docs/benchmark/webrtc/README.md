# The records behind the WebRTC benchmark

What [benchmark-webrtc.md](../../benchmark-webrtc.md) says comes from these files, except for werift 0.29.5, whose numbers are in [the history](../history/rtc.jsonl). Everything here ran on 29 and 30 December 2026 on one Windows computer.

| File | What it holds |
| --- | --- |
| `trials.jsonl` | Every trial of the first session, one line each: ours after each change up to `49cb7a4`, and all versions of the others |
| `trials_again.jsonl` | The second session: ours before and after the last fix, `e28fe52`, and the newest version of each of the others |
| [attempts-rtc.tsv](../attempts-rtc.tsv) | What was tried to make ours cheaper and smaller, with the numbers before and after, and what was dropped |
| `checks/` | What the checks printed on 31 December 2026 at commit `3672acc`, where all libraries are as in `e28fe52`: all rules and the 1088 Blood tests (`check.txt`), the 59 end-to-end tests of the apps and pages (`e2e.txt`), DTLS with OpenSSL in seven ways, shortened (`dtls_openssl.txt`), and the official Opus test vectors (`opus_vectors.txt`) |

`node tools/bench/table.mjs docs/benchmark/webrtc/trials.jsonl` prints the medians and the ranges again.

A line has the contestant (`echo`), a hash of its program and how it was started (`build`), the work, the cost, the memory in the middle of the work (`busy_mb`), the delay, how much was sent and came back, and how many processors other programs used meanwhile (`other_cores`). `failed` says why a trial doesn't count.

## How it was checked

- **The work was done.** The load program compares every byte that comes back with what it sent. A trial fails if one message of a data channel or more than one packet of audio in a thousand is missing, or if anything comes back wrong or twice. We tried that with an echo that drops and one that doubles.
- **Processor time is counted in cycles** of all threads, not in Windows' ticks of 15.6 ms. `meter.py` turns them into seconds with a loop of known length that it runs at a high priority. An earlier version of that loop was sometimes interrupted, and then a trial seemed to cost too much. No trial here is from before that was corrected.
- **A disturbed trial was made again.** While other programs kept all processors busy, the same work cost up to twice as much. The five trials of each contestant with the least disturbance count, see [tracking.md](../tracking.md). At first the contestants only took turns, and some met the busy minutes in every round.
- **A trial can fail without a defect.** Of the trials with long messages, 6 failed, all with webrtc-rs: one of 31 in the first session and 5 of 15 in the second. Each time the last 16 messages were missing, which is all that were on their way. In 270 short runs of our echo alone, of which we kept only the count, the last messages were missing 8 times. We think that Windows dropped them, because it holds only 64 KB for a socket, and that they would have come again after the 0.5 s that the load program waits. We didn't record that it was so. Such a trial is made again, like all that fail.
- **All of them encrypted.** We checked which SRTP profile each library chooses. The report names those that use the older one, because it costs more.
- **The others had a fair chance.** Each was built for release with link-time optimization where its tools have it. The six written in Rust, C or C++ were built once for speed and once for size, and the better number counts. Where a library couldn't do the work, we looked for the reason before we wrote it down. Once the reason was ours: the echo for two older versions of libpeer took a running call for one that never connected, and hung up. It was corrected, and those two were measured again.
- **Our program is one file for all numbers.** The size belongs to the same build as the speed.

## Did it stay right?

Faster cryptography is worth nothing if it is wrong. So the tests don't only compare it with itself:

- **Published vectors**: RFC 6979 for signatures with P-256, RFC 5903 for its key exchange, RFC 3711 and RFC 7714 for SRTP.
- **OpenSSL**: each accepts what the other signed, both derive the same SRTP keys, and `tools/e2e/dtls_openssl.mjs` makes DTLS connections with it in both roles.
- **A slow way to the same result**: the new multiplications of P-256 against plain doubling and adding, at the edges where a carry could get lost, and every entry of the table against the multiple that it should be.
- **Damage**: every flipped bit and every cut of an SRTP packet is refused, and none of it traps.
- **Chrome** calls our echo and answers our offers, over UDP and TCP, while the call grows and ICE starts again.
- **Reviewers who had not written the code** read it, models of two vendors in several rounds, and each fix was read again. The last rounds, about long messages, found that two packets could leave after a timeout, that control chunks could come behind data, and that an acknowledgement could wait 200 ms without need. Each fix has a test that failed before it.

What stays open: nobody has audited the cryptography. We looked for branches and table lookups that depend on a secret only in what the compiler makes before it chooses the machine's instructions, and keys stay in memory after a call has ended.
