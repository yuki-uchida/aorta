# WebRTC benchmark

`lib/rtc` against nine other WebRTC libraries, on 29 and 30 December 2026: how much processor time and memory a server needs for its calls, and how large its program is. The computer has an Intel Core i7-10700F, 32 GB of memory and Windows 11. [performance.md](performance.md) has the older versions of every library, what each of our changes did, and the ranges of the newest measurement. [webrtc/](benchmark/webrtc/README.md) has every trial and how it was checked, except for werift 0.29.5: that is from the nightly session of 31 December, of which only the medians and ranges are kept, in [the history](benchmark/history/rtc.jsonl).

## Results

| | Audio, µs per packet | Short messages, µs each | Long messages, ms per MB | A new call, ms | Memory in 100 calls, MB | Size, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| aortum | **11.9** | **14.6** | **9.55** | **0.55** | **2.52** | **0.78** |
| str0m 0.26.0 | 15.9 | 26.0 | 20.4 | 4.50 | 12.1 | 1.91 |
| webrtc-rs 0.21.5 | 29.2 | 45.5 | 13.9 | 1.54 | 38.5 | 3.09 |
| rustrtc 0.6.18 | 21.0 | 33.9 | 10.5 | 1.54 | 16.0 | 2.80 |
| rtci 1.6.1 | 21.6 | 26.4 | 17.1 | 1.69 | 18.1 | 6.30 |
| libpeer, commit 5b849de | 30.3 | 43.9 | 30.1 | 4.80 | 10.3 | 0.84 |
| libdatachannel 0.25.0 | 38.3 | 64.3 | 42.4 | 2.28 | 15.5 | 1.85 |
| Pion 4.2.32 | 38.5 | 92.0 | 70.9 | 4.33 | 35.5 | 10.1 |
| aiortc 1.18.0 | 69.2 | 200 | 156 | 5.27 | 49.9 |  |
| werift 0.29.4 | 106 | 128 | 107 | 10.7 | 129 |  |

- **CPU** is the time that all threads of the program were running, Windows' own work for its sockets included.
- **Memory** is the private working set in the middle of 100 calls with audio: what the program keeps in RAM and shares with nobody.
- **Size** is one program without anything to install next to it. aiortc and werift need Python and Node, so they have no size here.
- Six of the others have a program built for speed and one built for size. Each number is from the better one, so no single program of theirs has all numbers of its row. Ours is the same program in every column.

aortum was ahead in every column, also against the older versions, and its ranges never overlap with those of anybody else.

- **Audio** takes a quarter less than with str0m 0.26.0, and a sixth less than with str0m 0.9.0, the cheapest version of any other library.
- **Short messages** take 44 % less than with str0m.
- **Long messages** are the closest race: 9.55 ms (9.50 to 9.63) against 10.5 (10.4 to 10.6) with rustrtc, 9 % less.
- **A new call** takes about a third of the time that it takes webrtc-rs and rustrtc.
- **Memory** is a quarter of what libpeer needs, the next best.
- **Size** is 7 % less than that of libpeer, which is written in C for microcontrollers.

**Measured again.** After these trials we mended one more defect in our library, so on the evening of 30 December it took turns with the newest version of each of the others once more. Our numbers were 12.1, 14.5, 9.72, 0.56, 2.52 and 0.78, in the order of the table. We were ahead in every column again, and no ranges overlapped. rustrtc came closer in long messages, with 10.3 ms (10.2 to 10.4) against our 9.72 (9.71 to 9.84), 6 % less.

## If you need one of the others

Blood is too young for a product, so these numbers are also meant to help you choose among the others. We measured about a year of releases of each. A change is named here if the trials of the two versions don't overlap, and [performance.md](performance.md) has them all.

| | What stands out | What newer versions changed |
| --- | --- | --- |
| str0m | Costs the least for audio | From 0.21.0 to 0.26.0 a new call went from 1.9 to 4.5 ms and the program from 1.35 to 1.91 MB. Long messages cost 9 % more. For audio the trials overlap |
| rtci | Short messages cost about as little as with str0m. The program is large, 6 MB even when it is built for size | 1.0.0 took a third off audio and messages. The trials of 1.6.1 overlap with it |
| rustrtc | Long messages cost the least | Long messages went from 13.8 to 10.5 ms per MB in a year. It needed a patch to ask a client for its certificate, and it can't tell text from binary messages |
| webrtc-rs | Long messages cost little | 0.20.0, a rewrite, cut long messages from 31 to 11 ms per MB, but memory grew from 17 to 40 MB. 0.21.5 more than halved the cost of a new call, and made audio and messages 11 to 27 % dearer |
| libpeer | The smallest program | The newest commit is 12 % smaller, and needs 12 to 16 % more for messages and 18 % more for a new call |
| libdatachannel | About 20 threads, and more than twice the cost of str0m | 0.24.5 needs 16 % more memory than 0.23.1. 0.25.0 took 10 % off long messages |
| Pion | Audio costs about as much as with libdatachannel, messages more | From 4.1.6 to 4.2.32, short messages went from 77 to 92 µs and long ones from 57 to 71 ms per MB |
| aiortc | One core is full with 5000 short messages a second | 1.18.0 needs 21 % more for long messages than 1.15.0 |
| werift | Audio costs 5 times as much with 0.29.5 as with str0m | Memory halved from 0.22.2 to 0.29.4. 0.29.5 took 25 % off audio, 38 % off short messages, 17 % off long ones and 23 % off a new call |

What follows is our opinion and not a measurement. A server that handles many calls is well served by str0m if you can live with moving its bytes yourself, as you would with ours. libpeer is made for a device with a call of its own, not for a server. If your product is in Go, C++, Python or TypeScript, stay with the library of that language: with a hundred calls, processor time is rarely what decides. Before all of this comes what we didn't measure: which features you need, who looks after the library, and whose cryptography it uses.

## The same work for everyone

Each contestant is a small server around one library. It takes an offer over HTTP, answers it, and sends every packet of audio and every message back. One load program makes the calls to all of them. It is built on our own library and checks every byte that comes back.

| Work | What happens |
| --- | --- |
| Audio | 100 calls, each with one packet of 80 bytes every 20 ms, for 5 s. That is Opus at 32 kbit/s, 5000 packets a second in and 5000 out. |
| Short messages | The same with messages of 80 bytes on a data channel, reliable and in order |
| Long messages | One call that keeps 16 messages of 16 KB on their way, for 3 s |
| A new call | Calls that end as soon as the first audio has come back, four at a time, for 3 s |

All of them speak DTLS 1.2 with a P-256 certificate, answer over UDP on 127.0.0.1, and write no log. A trial counts only if the work was done: no message may be missing, at most one packet of audio in a thousand, and nothing may come back wrong or twice.

Audio is encrypted with AES-GCM by all but rustrtc, libpeer and the small libdatachannel, which chose the older AES-CM with HMAC-SHA1. That costs more.

| | Version | Built with | Good to know |
| --- | --- | --- | --- |
| aortum | commit `49cb7a4` | Blood 0.0.25, `--opt s --lto full` | one thread |
| str0m | 0.26.0 | Rust 1.96, Windows' own cryptography | Sans-I/O as we are, one thread |
| webrtc-rs | 0.21.5 | Rust 1.96, Tokio, `ring` | one thread, which was cheaper than several. A UDP socket for each call |
| rustrtc | 0.6.18 | Rust 1.96, Tokio | one thread, which was cheaper than several. One patch, see below |
| rtci | 1.6.1 | Rust 1.96, `ring` | |
| libpeer | commit `5b849de` | clang 21, Mbed TLS 4.1.0, libsrtp 2.4.2 | made for microcontrollers. Each call has a socket of its own, and a thread of our echo program. Four patches, see below |
| libdatachannel | 0.25.0 | MSVC 14.44, OpenSSL 3.6.5, the small one with Mbed TLS 3.6.8 | one UDP port for all calls, about 20 threads |
| Pion | 4.2.32 | Go 1.27.5, `GOAMD64=v3` | without interceptors, so without RTCP reports and NACK, which an echo doesn't need |
| aiortc | 1.18.0 | Python 3.12 | needs a whole core for the short messages |
| werift | 0.29.4 | Node 24 | its version 0.22.2 has no number for short messages, because some never came back in time |

## What to keep in mind

- **The others do more.** Pion, webrtc-rs and libdatachannel have WebSocket, statistics, simulcast, bandwidth estimation or SRTP profiles that we don't have. A linker leaves out most of what a program doesn't call, but not all of it.
- **Nobody has audited our cryptography**, and it is written in a young language. The others use OpenSSL, Mbed TLS, `ring`, RustCrypto, Windows or Go's standard library. For a product, that counts for more than any number here.
- **All of it ran on Windows.** On Linux, Pion, webrtc-rs and libdatachannel can send many packets with one system call, and their sockets cost less. The order may be another one there. Nor did we measure on ARM, or on a processor without AVX2.
- **Echoing isn't a media server.** Nothing here measures forwarding to many listeners, video, or a network that loses packets.
- **The load program uses our library.** It is the same for all contestants and runs in a process of its own that isn't counted. [Real browsers and other libraries](webrtc-interop.md) test that ours works with others.
- **We patched two of them** so that they could do the work at all. libpeer mixed up text and binary messages, didn't notice the end of a call, worked on a record twice and shared one timer between all calls. rustrtc never asked for the certificate of a client. The patches lie next to their echo programs.
- **Other programs ran on the computer.** A trial that they disturbed was made again, as [tracking.md](benchmark/tracking.md) says. Still, only numbers whose ranges don't overlap should be called different.

## Where our time goes

About 80 % of the processor time of an audio call is Windows sending, receiving and waiting, one system call for each datagram. Our own code takes 18 %, most of it for encryption. With long messages, sending alone is about half of everything, so what helps there is to send fewer packets. These were the largest steps on the way here, each measured alone when it was made. [What was tried](benchmark/attempts-rtc.tsv) has all of them, and what was dropped.

| Change | Effect |
| --- | ---: |
| SRTP with AES-GCM first, and the older profile two AES blocks at a time | audio -33 % |
| P-256 with a comb and a field made for its prime | a new call -56 % |
| Acknowledgements that travel with data | short messages -17 %, long ones -24 % |
| Sorted lists instead of trees and maps in SCTP | size -7.5 % |
| A checksum of our own with 4 KB of tables | size -4 % |
| X25519 without the table of Ed25519 | size -3.8 % |
| Fewer packets: the short end of a long message goes along with the next one | long messages -4 % |
| The checksum of a long packet without tables, 32 bytes at a time | long messages -3 % |

## Repeat it

You need Windows 11 with Git Bash, Node 24, Python 3.12, [uv](https://docs.astral.sh/uv/), Blood 0.0.25, Rust 1.96, Go 1.27.5 and Visual Studio's C++ build tools.

```sh
cd tools/bench
export BENCH_WORK=$PWD/work
export BENCH_MACHINE="my computer"   # a new name, so that every version is measured and not only what is new
node track.mjs build rtc      # downloads and builds every version of the others
node track.mjs run rtc        # measures, and writes docs/performance.md
node table.mjs ../../docs/benchmark/webrtc/trials.jsonl   # the medians and ranges of our trials again
```

Each `build.sh` starts from an empty folder and downloads fixed versions. All of them together take some hours and 40 GB.
