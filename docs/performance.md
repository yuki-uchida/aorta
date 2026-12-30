# How fast each library is, how it got there, and how the others develop

This page is written by `node tools/bench/track.mjs` from [the histories](benchmark/history). Don't edit it by hand. [How it is measured](benchmark/tracking.md) says what the numbers mean and how to add to them.

aorta is an experiment in a young language, and nobody has audited its cryptography. If you are looking for a library for a commercial product, read this page as a comparison of the others: each part has their languages, licenses and releases, and shows whether new versions got cheaper.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/overview-dark.svg"><img alt="aorta in percent of the best other implementation, for each library and measure" src="benchmark/charts/overview-light.svg"></picture>

## The computer

All numbers of a chart are from one computer. Each session notes what it is made of, and a change gets a column of its own. A program on another processor or system, such as Linux, may do better or worse against the others.

|  | Since 2026-12-29 |
| --- | --- |
| Processor | Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, 8 cores, 16 threads, 16 MB of L3 cache |
| Memory | 2 × 16 GB DDR4 at 2933 MT/s |
| System | Microsoft Windows 11 Pro 26H2, build 26300.10251 |
| Power plan | High performance |
| Real-time protection of Microsoft Defender | on |

## rtc: WebRTC calls

Every program answers calls and sends back all audio and messages that they bring, over real sockets.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/rtc-dark.svg"><img alt="rtc: WebRTC calls: our numbers after each change, next to other implementations" src="benchmark/charts/rtc-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | Audio, 100 calls, µs of CPU per packet | Short messages, 100 calls, µs of CPU per message | Long messages, ms of CPU per MB | A new call, ms of CPU | Memory in 100 calls, MB | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 12.1 (12.1 to 12.9) | 14.8 (14.4 to 15.3) | 9.74 (9.69 to 9.86) | 0.56 (0.55 to 0.56) | 2.51 (2.48 to 2.52) | 0.78 |
| str0m 0.26.0 | 15.4 (15.1 to 16.0) | 26.5 (25.9 to 26.7) | 20.6 (20.1 to 20.9) | 4.44 (4.41 to 4.52) | 12.0 (11.9 to 12.1) | 1.91 |
| webrtc-rs 0.21.5 | 29.1 (28.1 to 31.0) | 46.5 (44.9 to 48.8) | 14.1 (13.9 to 14.3) | 1.52 (1.50 to 1.55) | 38.5 (38.4 to 38.5) | 3.09 |
| rustrtc 0.6.18 | 20.6 (20.2 to 21.1) | 34.7 (34.1 to 36.0) | 10.4 (10.3 to 10.5) | 1.55 (1.52 to 1.60) | 16.0 (16.0 to 16.1) | 2.80 |
| rtci 1.7.0 | 20.6 (20.3 to 21.6) | 26.2 (26.0 to 26.4) | 17.3 (16.9 to 17.7) | 1.71 (1.70 to 1.77) | 18.3 (18.1 to 18.3) | 6.27 |
| libpeer 2026-08-23-5b849de | 30.2 (30.2 to 32.6) | 45.6 (44.5 to 46.1) | 30.2 (29.9 to 31.5) | 4.81 (4.72 to 4.86) | 10.3 (10.2 to 10.4) | 0.84 |
| libdatachannel 0.25.0 | 37.4 (37.3 to 38.7) | 63.1 (62.7 to 63.7) | 42.7 (41.5 to 43.1) | 2.15 (2.13 to 2.20) | 15.4 (15.3 to 15.5) | 1.85 |
| pion 4.2.32 | 40.3 (37.6 to 42.0) | 92.6 (91.8 to 93.4) | 71.2 (70.2 to 71.6) | 4.11 (4.06 to 4.30) | 35.2 (34.7 to 68.6) | 10.1 |
| aiortc 1.18.1 | 70.3 (69.3 to 72.0) | 200 (200 to 201) | 158 (152 to 160) | 5.16 (5.10 to 5.17) | 49.6 (49.6 to 49.9) |  |
| werift 0.29.5 | 79.6 (77.8 to 81.8) | 80.6 (80.2 to 81.5) | 82.1 (80.5 to 83.8) | 8.16 (8.08 to 8.44) | 131 (128 to 131) |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it. [What we tried and dropped](benchmark/attempts-rtc.tsv) has the rest.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-29 | [0bf9813](../../../commit/0bf9813) | Go on to the next datagram after one that is too long |  |
| 2 | 2026-12-29 | [f10b675](../../../commit/f10b675) | Let data take the SACK along, and answer packets that came together with one | data −18 %, bulk −30 % |
| 3 | 2026-12-29 | [294ff6d](../../../commit/294ff6d) | Compute the checksums of SCTP and STUN with small tables<br>Open a data channel whose answer has zeros behind it, as Pion sends | bulk +4 %, size −3 % |
| 4 | 2026-12-29 | [f8addde](../../../commit/f8addde) | Make X25519 public keys without a table of 28 KB | connect +3 %, size −4 % |
| 5 | 2026-12-29 | [839f839](../../../commit/839f839) | Keep what SCTP waits for in sorted lists instead of trees and maps | memory −2 %, size −7 % |
| 6 | 2026-12-29 | [55f3b28](../../../commit/55f3b28) | Take ECDH's scalar five bits at a time with signed digits<br>Verify P-256 signatures with one joint multiplication that may take its own time<br>Make multiples of the P-256 generator with a signed comb<br>Invert in the P-256 fields with far fewer multiplications<br>Multiply in the P-256 field with a reduction made for its prime, and square with fewer products | connect −30 %, size −10 % |
| 7 | 2026-12-29 | [050cfac](../../../commit/050cfac) | Encrypt SRTP's old profile two AES blocks at a time with byte shuffles<br>Hash the HMAC pads of SRTP's old profile once for each key<br>Add SRTP and SRTCP with AEAD_AES_128_GCM (RFC 7714)<br>Say where P-256's constant-time code ends, and which functions carry RustCrypto's steps | audio −28 %, memory +10 %, size +2 % |
| 8 | 2026-12-29 | [f25829b](../../../commit/f25829b) | Compute the checksum of a full SCTP packet in three parts at once |  |
| 9 | 2026-12-29 | [6b55b76](../../../commit/6b55b76) | Take 26 KB out of a program with small helpers of our own<br>Hand a datagram to the loop instead of a copy of it | size −3 % |
| 10 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn<br>Keep strangers from crowding out the clients of the TURN server<br>Let an app say how much one connection may bring in a turn<br>Count the pause of a crowded loop as part of its wait, and refuse port 0<br>Write the TURN server's attributes with the shared helper<br>Tell whether a client of the TURN server has an allocation<br>Let a loop with many sockets wait less often on Windows<br>Make the TURN server cheaper per packet and per allocation<br>Test that a channel number that was never bound is dropped<br>Add a Sans-I/O TURN server<br>Open and close UDP sockets while the loop runs<br>Protect no packet that gets too long for the other side to take<br>Take a message in any number of pieces, and keep packets under 1280 bytes | bulk +4 %, size +1 % |
| 11 | 2026-12-29 | [083f405](../../../commit/083f405) | Look for the end of a header name many bytes at a time<br>Look for the end of a header value 32 bytes at a time<br>Read request heads in one pass and make header strings only when asked<br>Write HTTP answers without formatting strings | data −3 %, size +1 % |
| 12 | 2026-12-29 | [fb2da18](../../../commit/fb2da18) | Know the TURN server's own addresses behind a NAT and behind NAT64<br>Finish SCTP messages without a look at everything else that waits<br>Hold closing connections to their share of a turn too |  |
| 13 | 2026-12-30 | [eead548](../../../commit/eead548) | Fold the checksum of long packets without tables | bulk −3 % |
| 14 | 2026-12-30 | [bf2efc4](../../../commit/bf2efc4) | Fill the packet that the end of a long message leaves half empty | bulk −4 % |
| 15 | 2026-12-30 | [49cb7a4](../../../commit/49cb7a4) | End recovery with the last chunk that had gone out<br>Give up a message when it is lost, and offer every packet the SACK<br>Send one packet after a timeout, and control chunks before data |  |
| 15 | 2026-12-30 | [49cb7a4](../../../commit/49cb7a4) | End recovery with the last chunk that had gone out |  |
| 16 | 2026-12-30 | [e28fe52](../../../commit/e28fe52) | End recovery with the last chunk that went out, whatever expired behind it |  |
| 16 | 2026-12-30 | [e28fe52](../../../commit/e28fe52) | End recovery with the last chunk that went out, whatever expired behind it |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/rtc-versions-dark.svg"><img alt="rtc: WebRTC calls: the measured versions of every other implementation" src="benchmark/charts/rtc-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [str0m](https://github.com/algesten/str0m) | Rust | MIT OR Apache-2.0 | 0.26.0 | 2026-11-22 |
| [webrtc-rs](https://github.com/webrtc-rs/webrtc) | Rust | MIT OR Apache-2.0 | 0.21.5 | 2026-12-22 |
| [rustrtc](https://github.com/restsend/rustrtc) | Rust | MIT | 0.6.18 | 2026-12-18 |
| [rtci](https://github.com/rtci-dev/rtci) | Rust | MIT OR Apache-2.0 | 1.7.0 | 2026-12-29 |
| [libpeer](https://github.com/sepfy/libpeer) | C | MIT | 2026-08-23-5b849de | 2026-08-23 |
| [libdatachannel](https://github.com/paullouisageneau/libdatachannel) | C++ | MPL-2.0 | 0.25.0 | 2026-11-29 |
| [pion](https://github.com/pion/webrtc) | Go | MIT | 4.2.32 | 2026-12-27 |
| [aiortc](https://github.com/aiortc/aiortc) | Python | BSD-3-Clause | 1.18.1 | 2026-12-30 |
| [werift](https://github.com/shinyoshiaki/werift-webrtc) | TypeScript | MIT | 0.29.5 | 2026-12-30 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| str0m 0.9.0 | 2025-06-02 |  |  |
| str0m 0.21.0 | 2026-06-27 | data +4 %, bulk −22 %, memory +12 %, size +18 % | Allocates less when depacketizing and in the AV1 and aws-lc-rs code paths, and is faster with Apple crypto; none of it is on the path this benchmark uses on Windows. [source](https://github.com/algesten/str0m/blob/main/CHANGELOG.md) |
| str0m 0.26.0 | 2026-11-22 | bulk +9 %, connect +139 %, memory +17 %, size +42 % | Parses SDP about 6 times faster, keeps less RTX receive memory, and builds Mid and Rid from text without allocating. [source](https://github.com/algesten/str0m/blob/main/CHANGELOG.md) |
| webrtc-rs 0.14.0 | 2025-09-20 |  |  |
| webrtc-rs 0.20.0 | 2026-07-31 | data −15 %, bulk −64 %, connect +90 %, memory +130 %, size −12 % | A rewrite of the async crate on top of a sans-I/O core; its changelog says nothing about speed, memory or size. [source](https://github.com/webrtc-rs/webrtc/blob/master/CHANGELOG.md) |
| webrtc-rs 0.21.5 | 2026-12-22 | audio +11 %, data +12 %, bulk +27 %, connect −58 %, memory −3 %, size +13 % |  |
| rustrtc 0.3.0 | 2026-01-12 |  |  |
| rustrtc 0.3.80 | 2026-06-20 | audio −18 %, data +11 %, bulk −6 %, connect −30 %, memory −21 %, size +71 % |  |
| rustrtc 0.6.18 | 2026-12-18 | data −3 %, bulk −19 %, memory +19 %, size +14 % | Faster SRTP and a leaner SCTP send path (0.6.6), and fewer allocations and no blocking reception reports on the RTP relay path (0.6.11). [source](https://github.com/restsend/rustrtc/blob/main/CHANGELOG.md) |
| rtci 0.5.0 | 2026-11-30 |  |  |
| rtci 1.0.0 | 2026-12-14 | audio −34 %, data −32 %, bulk −35 %, connect −10 %, memory −23 %, size +19 % | Names zero-allocation RTP header parsing and writing (0.7.0), higher SCTP throughput over wide-area paths, and a faster TURN server. [source](https://github.com/rtci-dev/rtci/blob/master/CHANGELOG.md) |
| rtci 1.6.1 | 2026-12-29 | none beyond the noise |  |
| rtci 1.7.0 | 2026-12-29 | none beyond the noise |  |
| libpeer 2025-08-22-db70286 | 2025-08-22 |  |  |
| libpeer 2025-09-29-9319aa4 | 2025-09-29 | none beyond the noise | libpeer has no changelog; the commits since the one before are fixes. [source](https://github.com/sepfy/libpeer/commits/9319aa4) |
| libpeer 2026-08-23-5b849de | 2026-08-23 | data +12 %, bulk +16 %, connect +18 %, size −12 % | libpeer has no changelog; the commits since move to Mbed TLS 4.1 and add a Zephyr port, and none names speed, memory or size. [source](https://github.com/sepfy/libpeer/commits/5b849de) |
| libdatachannel 0.23.1 | 2025-06-26 |  |  |
| libdatachannel 0.24.5 | 2026-06-12 | memory +16 % | Its release notes name no work on speed, memory or size since 0.23.1. [source](https://github.com/paullouisageneau/libdatachannel/releases) |
| libdatachannel 0.25.0 | 2026-11-29 | bulk −10 %, size +1 % | "Reduce internal message handoff overhead". [source](https://github.com/paullouisageneau/libdatachannel/releases/tag/v0.25.0) |
| pion 4.1.6 | 2025-10-15 |  |  |
| pion 4.2.16 | 2026-06-29 | data +8 %, size +7 % | 4.2.0 turned on RACK in SCTP and lists allocation and atomics work in ice, rtp, interceptor and srtp. [source](https://github.com/pion/webrtc/releases/tag/v4.2.0) |
| pion 4.2.32 | 2026-12-27 | bulk +22 %, size +6 % | Its release notes name no work on speed, memory or size since 4.2.16. [source](https://github.com/pion/webrtc/releases) |
| aiortc 1.10.1 | 2025-02-02 |  |  |
| aiortc 1.15.0 | 2026-07-13 | none beyond the noise | Its changelog names no work on speed or size since 1.10.1; 1.15.0 allows PyAV 17, which fixes a per-frame memory leak. [source](https://github.com/aiortc/aiortc/blob/main/docs/changelog.rst) |
| aiortc 1.18.0 | 2026-12-21 | bulk +21 %, connect +14 %, memory +7 % | Its changelog names no work on speed, memory or size since 1.15.0. [source](https://github.com/aiortc/aiortc/blob/main/docs/changelog.rst) |
| aiortc 1.18.1 | 2026-12-30 | none beyond the noise | It limits the time and memory that reassembling SCTP data takes, and respects the receive window of the peer. [source](https://github.com/aiortc/aiortc/blob/main/docs/changelog.rst) |
| werift 0.22.2 | 2025-06-29 |  | In our trials with several calls its messages came back about a second late and some were missing at the end, so it has no number for them. |
| werift 0.24.0 | 2026-07-24 | bulk +7 %, memory −32 % | 0.22.3 removed dependencies, and 0.23.0 names performance work and new CRC32 and CRC32C code. [source](https://github.com/shinyoshiaki/werift-webrtc/releases/tag/v0.23.0) |
| werift 0.29.4 | 2026-12-12 | data +18 %, bulk +13 %, memory −28 % | 0.24.1 removed runtime dependencies, 0.26.0 fixed memory leaks after close(), and 0.29.0 stopped SCTP from flooding the network with small messages. [source](https://github.com/shinyoshiaki/werift-webrtc/releases) |
| werift 0.29.5 | 2026-12-30 | audio −25 %, data −38 %, bulk −17 %, connect −23 % | Names about 30 % less CPU for each RTP packet, 23 % less for bulk data and 18 to 26 % less for small messages. [source](https://github.com/shinyoshiaki/werift-webrtc/releases/tag/v0.29.5) |

</details>

## rtc: TURN server

Every server relays between the same clients and peers, over UDP.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/turn-dark.svg"><img alt="rtc: TURN server: our numbers after each change, next to other implementations" src="benchmark/charts/turn-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | Audio over channels, 100 clients, µs of CPU per packet | Audio in indications, 100 clients, µs of CPU per packet | As much as goes through, ms of CPU per MB | Lost in that, % of the packets | A new relay, ms of CPU | Memory for one of 1000 relays, KB | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 12.5 (12.4 to 13.1) | 12.8 (12.7 to 13.2) | 7.04 (6.97 to 7.19) | 2.79 (2.77 to 2.85) | 0.18 (0.18 to 0.18) | 1.08 (1.07 to 1.09) | 0.45 |
| coturn 4.19.2 | 25.4 (25.2 to 26.0) | 27.3 (27.1 to 28.5) | 7.38 (7.19 to 8.40) | 0.00 | 0.47 (0.46 to 0.47) | 23.7 (23.6 to 23.7) | 7.45 |
| libjuice 1.7.6 | 59.4 (58.6 to 60.9) | 59.9 (59.7 to 64.3) | 8.91 (8.86 to 9.00) | 0.00 | 0.26 (0.26 to 0.27) | 6.33 (6.32 to 6.34) | 0.22 |
| webrtc-rs 0.17.5 | 25.9 (25.4 to 26.6) | 27.7 (27.4 to 28.7) | 8.93 (8.87 to 9.25) | 0.00 | 1.10 (1.08 to 1.12) | 75.1 (75.0 to 75.2) | 1.03 |
| pion 5.1.5 | 22.3 (21.9 to 22.6) | 26.6 (26.3 to 27.1) | 11.7 (11.4 to 11.8) | 0.00 | 0.41 (0.39 to 0.44) | 25.0 (24.3 to 25.3) | 4.00 |
| node-turn 0.0.6 |  | 54.3 (53.9 to 55.5) |  |  |  |  |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it. [What we tried and dropped](benchmark/attempts-turn.tsv) has the rest.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-29 | [4b42102](../../../commit/4b42102) | Add a Sans-I/O TURN server |  |
| 2 | 2026-12-29 | [b970ef9](../../../commit/b970ef9) | Make the TURN server cheaper per packet and per allocation<br>Test that a channel number that was never bound is dropped | memory −25 % |
| 3 | 2026-12-29 | [855e004](../../../commit/855e004) | Let a loop with many sockets wait less often on Windows | channel −67 %, indication −66 %, allocate −6 % |
| 4 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn<br>Keep strangers from crowding out the clients of the TURN server<br>Let an app say how much one connection may bring in a turn<br>Count the pause of a crowded loop as part of its wait, and refuse port 0<br>Write the TURN server's attributes with the shared helper<br>Add a TURN server program<br>Tell whether a client of the TURN server has an allocation |  |
| 5 | 2026-12-29 | [fb2da18](../../../commit/fb2da18) | Know the TURN server's own addresses behind a NAT and behind NAT64<br>Finish SCTP messages without a look at everything else that waits<br>Try 16 different ports for a relay instead of some of them twice<br>Hold closing connections to their share of a turn too |  |
| 6 | 2026-12-30 | [bf2efc4](../../../commit/bf2efc4) | Fill the packet that the end of a long message leaves half empty<br>Fold the checksum of long packets without tables |  |
| 7 | 2026-12-30 | [49cb7a4](../../../commit/49cb7a4) | End recovery with the last chunk that had gone out<br>Give up a message when it is lost, and offer every packet the SACK<br>Send one packet after a timeout, and control chunks before data |  |
| 7 | 2026-12-30 | [49cb7a4](../../../commit/49cb7a4) | End recovery with the last chunk that had gone out |  |
| 8 | 2026-12-30 | [e28fe52](../../../commit/e28fe52) | End recovery with the last chunk that went out, whatever expired behind it |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/turn-versions-dark.svg"><img alt="rtc: TURN server: the measured versions of every other implementation" src="benchmark/charts/turn-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [coturn](https://github.com/coturn/coturn) | C | BSD-3-Clause | 4.19.2 | 2026-11-18 |
| [libjuice](https://github.com/paullouisageneau/libjuice) | C | MPL-2.0 | 1.7.6 | 2026-11-29 |
| [webrtc-rs](https://github.com/webrtc-rs/webrtc) | Rust | MIT OR Apache-2.0 | 0.17.5 | 2026-12-25 |
| [pion](https://github.com/pion/turn) | Go | MIT | 5.1.5 | 2026-12-24 |
| [node-turn](https://github.com/Atlantis-Software/node-turn) | JavaScript | MIT | 0.0.6 | 2020-09-25 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| coturn 4.7.0 | 2025-05-30 |  |  |
| coturn 4.14.0 | 2026-06-21 | memory −3 % | Since 4.7.0: 4.8.0 checks packets faster, and 4.10.0 and 4.11.0 removed locks, allocations and redundant checks from the relaying path. [source](https://github.com/coturn/coturn/releases/tag/4.11.0) |
| coturn 4.19.2 | 2026-11-18 | memory +6 %, size +1 % | Since 4.14.0: 4.16.0 bounds memory under floods of unauthenticated requests and 4.17.0 answers Binding requests on a faster path. [source](https://github.com/coturn/coturn/releases/tag/4.17.0) |
| libjuice 1.5.9 | 2025-02-14 |  |  |
| libjuice 1.7.2 | 2026-05-27 | allocate −2 % | The changelogs since 1.5.9 say nothing about the speed, memory or size of the TURN server. [source](https://github.com/paullouisageneau/libjuice/releases) |
| libjuice 1.7.6 | 2026-11-29 | none beyond the noise | Caches the socket family instead of asking for it on every send. [source](https://github.com/paullouisageneau/libjuice/pull/385) |
| webrtc-rs 0.10.0 | 2025-05-14 |  |  |
| webrtc-rs 0.17.2 | 2026-07-20 | size −1 % | Its changelog says nothing about speed, memory or size. [source](https://github.com/webrtc-rs/webrtc/blob/v0.17.x/turn/CHANGELOG.md) |
| webrtc-rs 0.17.5 | 2026-12-25 | allocate +229 %, memory +527 %, size +30 % | The changelog says nothing; in the source the receive buffer of each relay grew from 1500 to 65535 bytes. [source](https://docs.rs/turn/0.17.5/src/turn/allocation/mod.rs.html) |
| pion 4.0.1 | 2025-04-17 |  |  |
| pion 5.0.10 | 2026-06-09 | indication +9 %, allocate +21 %, memory +15 %, size +8 % | The changelogs since 4.0.1 say nothing about speed, memory or size. [source](https://github.com/pion/turn/releases/tag/v5.0.0) |
| pion 5.1.5 | 2026-12-24 | none beyond the noise | The changelogs since 5.0.10 say nothing about the server's speed, memory or size. [source](https://github.com/pion/turn/releases) |
| node-turn 0.0.2 | 2018-09-20 |  |  |
| node-turn 0.0.4 | 2018-10-11 | none beyond the noise | No changelog. [source](https://www.npmjs.com/package/node-turn) |
| node-turn 0.0.6 | 2020-09-25 | none beyond the noise | No changelog. [source](https://www.npmjs.com/package/node-turn) |

</details>

## sound: codecs and sample rates

Every program does the same work on the same speech, 20 ms at a time, on one thread. The time is that of its fastest round by the clock, not processor time. Opus is encoded at 32 kbit/s from 16 kHz. libopus takes part with its cheapest setting, which writes what ours does. Its voice mode sounds better and costs several times as much, see [the quality](benchmark/sound.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/sound-dark.svg"><img alt="sound: codecs and sample rates: our numbers after each change, next to other implementations" src="benchmark/charts/sound-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | Encode Opus, µs per 20 ms | Decode Opus, CELT, µs per 20 ms | Decode Opus, SILK, µs per 20 ms | Encode G.722, µs per 20 ms | Decode G.722, µs per 20 ms | 48 kHz to 16 kHz, µs per 20 ms | 16 kHz to 48 kHz, µs per 20 ms | Memory for Opus both ways, KB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 20.0 (19.3 to 20.1) | 15.2 (14.9 to 15.3) | 11.9 (11.9 to 12.2) | 19.7 (19.6 to 20.1) | 16.6 (16.5 to 16.9) | 4.67 (4.65 to 4.77) | 2.83 (2.83 to 2.89) | 9.48 (9.44 to 9.60) |
| libopus 1.6.1 | 17.4 (17.1 to 17.5) | 13.0 (13.0 to 13.4) | 10.5 (10.5 to 10.7) |  |  |  |  | 49.2 (49.1 to 49.2) |
| pion 0.2.0 |  | 25.4 (25.4 to 25.4) | 20.9 (20.9 to 20.9) |  |  |  |  |  |
| soxr 0.1.3 |  |  |  |  |  | 2.92 (2.91 to 2.92) | 2.94 (2.89 to 2.97) |  |
| speexdsp 1.2.1 |  |  |  |  |  | 9.88 (9.67 to 9.94) | 8.32 (8.31 to 8.50) |  |
| rubato 5.2.0 |  |  |  |  |  | 7.62 (7.47 to 7.71) | 3.19 (3.16 to 3.21) |  |
| spandsp 3.1.2 |  |  |  | 15.3 (15.1 to 15.6) | 13.6 (13.3 to 13.6) |  |  |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it. [What we tried and dropped](benchmark/attempts-sound.tsv) has the rest.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-28 | [b7399af](../../../commit/b7399af) | Write the Opus trim only where the decoder reads it |  |
| 2 | 2026-12-28 | [f675411](../../../commit/f675411) | Convert sample rates eight samples at a time | encode −46 %, celt −50 %, silk −49 %, down −90 %, up −87 %, memory +26 % |
| 3 | 2026-12-28 | [61da215](../../../commit/61da215) | Decode Opus at 16 kHz, which is all that a call hears | celt −15 %, silk −37 %, g722 encode +3 %, memory −4 % |
| 4 | 2026-12-28 | [d76fddf](../../../commit/d76fddf) | Read Opus symbols without dividing, and filter SILK twelve taps at once | silk −41 %, g722 encode −3 % |
| 5 | 2026-12-28 | [10e4c8f](../../../commit/10e4c8f) | Encode Opus from 16 kHz, without converting to 48 kHz first | encode −38 %, down +24 %, up +41 %, memory −21 % |
| 6 | 2026-12-28 | [ebddd3a](../../../commit/ebddd3a) | Search Opus pulses eight lines at once, and number them with one table | encode −20 %, celt −3 % |
| 7 | 2026-12-29 | [33cca6d](../../../commit/33cca6d) | Decode the seams between Opus modes as libopus does |  |
| 8 | 2026-12-29 | [abc54c9](../../../commit/abc54c9) | Drop an unused constant and correct a comment in the Opus encoder |  |
| 9 | 2026-12-29 | [e12e3ff](../../../commit/e12e3ff) | Decode CELT faster with a four-lane inverse FFT | encode −2 %, celt −11 % |
| 10 | 2026-12-29 | [bd4131d](../../../commit/bd4131d) | Convert 16 kHz to 48 kHz 2.7 times as fast | up −62 % |
| 11 | 2026-12-29 | [d73bb20](../../../commit/d73bb20) | Rotate and reorder the inverse MDCT in one loop |  |
| 12 | 2026-12-29 | [24409e0](../../../commit/24409e0) | Read CELT pulses faster by skipping runs of zeros | celt −6 % |
| 13 | 2026-12-29 | [c768f40](../../../commit/c768f40) | Run the whole CELT inverse MDCT in vectors | celt −11 %, memory +20 % |
| 14 | 2026-12-29 | [99255a1](../../../commit/99255a1) | Filter three samples at once when CELT decodes to 16 kHz | celt −12 % |
| 15 | 2026-12-29 | [1b65410](../../../commit/1b65410) | Divide once per symbol in the Opus range decoder | celt −6 % |
| 16 | 2026-12-29 | [41d3d38](../../../commit/41d3d38) | Share one scratch buffer among the short blocks of a CELT frame<br>Scale CELT bands in place instead of in a second buffer | celt −7 %, memory +5 % |
| 17 | 2026-12-29 | [c3ba071](../../../commit/c3ba071) | Read the encoder's FFT result where it lies<br>Split the pulse counts of SILK in one loop<br>Limit decoded Opus samples eight at a time | encode −3 %, celt −5 %, silk −6 %, memory +14 % |
| 18 | 2026-12-29 | [dc8110d](../../../commit/dc8110d) | Move the CELT history along when a lost frame is made of noise |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/sound-versions-dark.svg"><img alt="sound: codecs and sample rates: the measured versions of every other implementation" src="benchmark/charts/sound-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [libopus](https://opus-codec.org) | C | BSD-3-Clause | 1.6.1 | 2026-01-13 |
| [pion](https://github.com/pion/opus) | Go | MIT | 0.2.0 | 2026-12-14 |
| [soxr](https://sourceforge.net/projects/soxr/) | C | LGPL-2.1 | 0.1.3 | 2018-02-24 |
| [speexdsp](https://gitlab.xiph.org/xiph/speexdsp) | C | BSD-3-Clause | 1.2.1 | 2022-06-24 |
| [rubato](https://github.com/HEnquist/rubato) | Rust | MIT | 5.2.0 | 2026-12-28 |
| [spandsp](https://github.com/freeswitch/spandsp) | C | LGPL-2.1 | 3.1.2 | 2026-12-03 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| libopus 1.4 | 2023-04-19 |  | [source](https://github.com/xiph/opus/releases/tag/v1.4) |
| libopus 1.5.2 | 2024-04-10 | none beyond the noise | 1.5, in between, improved the x86 (AVX2) and ARM (Neon) optimizations and added machine learning features; 1.5.2 fixes build problems and an AVX2 crash on Windows. [source](https://github.com/xiph/opus/releases/tag/v1.5) |
| libopus 1.6.1 | 2026-01-13 | encode +28 %, memory −19 % | 1.6 added bandwidth extension, 96 kHz and a 24-bit API, and its notes name no work on speed; 1.6.1 fixes minor issues. [source](https://gitlab.xiph.org/xiph/opus/-/tags/v1.6) |
| pion 0.1.0 | 2026-06-08 |  | [source](https://github.com/pion/opus/releases/tag/v0.1.0) |
| pion 0.2.0 | 2026-12-14 | celt −25 %, silk −1 % | Speeds up CELT stereo synthesis, parses packet frames without allocating and looks up pulse counts for small bit budgets. [source](https://github.com/pion/opus/releases/tag/v0.2.0) |
| soxr 0.1.1 | 2013-03-03 |  | [source](https://sourceforge.net/projects/soxr/files/) |
| soxr 0.1.2 | 2015-09-05 | none beyond the noise | [source](https://sourceforge.net/projects/soxr/files/) |
| soxr 0.1.3 | 2018-02-24 | none beyond the noise | SIMD enhancements: SSE, AVX, Neon. [source](https://sourceforge.net/projects/soxr/files/) |
| speexdsp 1.2rc3 | 2015-01-03 |  | [source](https://downloads.xiph.org/releases/speex/speexdsp-1.2rc3.tar.gz) |
| speexdsp 1.2.0 | 2019-06-07 | none beyond the noise | [source](https://downloads.xiph.org/releases/speex/speexdsp-1.2.0.tar.gz) |
| speexdsp 1.2.1 | 2022-06-24 | none beyond the noise | [source](https://downloads.xiph.org/releases/speex/speexdsp-1.2.1.tar.gz) |
| rubato 0.16.2 | 2025-03-31 |  | [source](https://crates.io/crates/rubato/0.16.2) |
| rubato 3.0.0 | 2026-05-20 | none beyond the noise | Better sinc and SIMD performance: smarter dot products, several accumulators, more inlining. [source](https://github.com/HEnquist/rubato#changelog) |
| rubato 5.2.0 | 2026-12-28 | none beyond the noise | Faster asynchronous sinc resampling with cubic, quadratic and linear interpolation; 4.0 and 5.0, in between, changed the API and sped up polynomial interpolation. [source](https://github.com/HEnquist/rubato#changelog) |
| spandsp 3.1.0 | 2026-07-31 |  | [source](https://github.com/freeswitch/spandsp/releases/tag/v3.1.0) |
| spandsp 3.1.2 | 2026-12-03 | none beyond the noise | [source](https://github.com/freeswitch/spandsp/releases/tag/v3.1.2) |

</details>

## evloop: the event loop

Every program is an echo server on 127.0.0.1 over TCP and UDP, under the same clients, and the CPU of all its threads counts. On Windows ours waits with WSAPoll, all that the standard library of Blood has, which looks at every socket each time. With 32 sockets or more it therefore asks for a pause of half a millisecond between two waits. That saves CPU, but the delay grows by a little more than the pause, so read the two together.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/evloop-dark.svg"><img alt="evloop: the event loop: our numbers after each change, next to other implementations" src="benchmark/charts/evloop-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | Short messages, 100 connections, µs of CPU per message | Their delay, median, µs | Their delay, 99 %, µs | As fast as they come back, 50 connections, µs of CPU per message | Datagrams, 100 senders, µs of CPU per datagram | Memory for one of 1000 idle connections, KB | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 21.2 (21.1 to 21.6) | 604 (603 to 631) | 1183 (1169 to 1193) | 12.2 (12.1 to 12.8) | 17.8 (17.6 to 18.2) | 0.63 (0.62 to 0.63) | 0.28 |
| libuv 1.53.0 | 17.2 (16.7 to 17.9) | 37.0 (36.0 to 37.0) | 80.0 (78.0 to 81.0) | 11.7 (11.6 to 11.8) | 13.1 (12.7 to 15.7) | 0.82 (0.82 to 0.82) | 0.22 |
| tokio 1.55.1 | 26.3 (25.5 to 28.2) | 38.0 (37.0 to 39.0) | 81.0 (79.0 to 82.0) | 13.1 (12.8 to 13.3) | 20.9 (19.7 to 22.5) | 1.60 | 0.31 |
| tokio-multi 1.55.1 | 27.9 (27.2 to 30.2) | 39.0 (38.0 to 39.0) | 83.0 (81.0 to 91.0) | 30.1 (28.7 to 39.2) | 22.8 (21.2 to 23.9) | 1.64 (1.57 to 1.65) | 0.37 |
| mio 1.2.6 | 21.1 (20.4 to 23.9) | 38.0 (37.0 to 39.0) | 80.0 (79.0 to 86.0) | 12.0 (11.9 to 12.2) | 15.8 (15.4 to 18.7) | 0.70 | 0.24 |
| go 1.27.5 | 23.9 (22.2 to 24.6) | 38.0 (38.0 to 39.0) | 80.0 (59.0 to 119) | 25.5 (24.7 to 26.8) | 19.1 (18.3 to 20.4) | 15.4 (15.3 to 15.5) | 1.88 |
| node 26.15.1 | 24.1 (23.5 to 26.7) | 37.0 (37.0 to 39.0) | 80.0 (80.0 to 83.0) | 14.6 (14.5 to 14.9) | 29.3 (25.4 to 36.7) | 4.04 (3.89 to 4.07) |  |
| asyncio 3.15.3 | 45.3 (44.3 to 47.6) | 60.0 (59.0 to 61.0) | 104 (102 to 115) | 27.1 (26.7 to 28.5) | 46.3 (45.0 to 56.0) | 66.4 (66.4 to 66.5) |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-28 | [abd5bc2](../../../commit/abd5bc2) | Let a loop listen on more than one address |  |
| 2 | 2026-12-28 | [38b4afc](../../../commit/38b4afc) | Read from sockets into a small buffer, and stop after a short read | tcp −8 %, flood −17 %, udp −10 % |
| 3 | 2026-12-28 | [616019c](../../../commit/616019c) | Ask an app for its deadline once a turn, not after everything that happens |  |
| 4 | 2026-12-29 | [6433f14](../../../commit/6433f14) | Hand a datagram to the loop instead of a copy of it<br>Go on to the next datagram after one that is too long |  |
| 5 | 2026-12-29 | [b925af8](../../../commit/b925af8) | Open and close UDP sockets while the loop runs | size +1 % |
| 6 | 2026-12-29 | [855e004](../../../commit/855e004) | Let a loop with many sockets wait less often on Windows | tcp −52 %, tcp delay +1565 %, tcp delay 99 +1369 %, size +1 % |
| 7 | 2026-12-29 | [e03bad8](../../../commit/e03bad8) | Count the pause of a crowded loop as part of its wait, and refuse port 0 |  |
| 8 | 2026-12-29 | [32f3b6f](../../../commit/32f3b6f) | Let an app say how much one connection may bring in a turn | flood +2 % |
| 9 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn |  |
| 10 | 2026-12-29 | [b798507](../../../commit/b798507) | Hold closing connections to their share of a turn too |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/evloop-versions-dark.svg"><img alt="evloop: the event loop: the measured versions of every other implementation" src="benchmark/charts/evloop-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [libuv](https://github.com/libuv/libuv) | C | MIT | 1.53.0 | 2026-09-24 |
| [tokio](https://github.com/tokio-rs/tokio) | Rust | MIT | 1.55.1 | 2026-12-27 |
| [tokio-multi](https://github.com/tokio-rs/tokio) | Rust | MIT | 1.55.1 | 2026-12-27 |
| [mio](https://github.com/tokio-rs/mio) | Rust | MIT | 1.2.6 | 2026-12-11 |
| [go](https://go.dev) | Go | BSD-3-Clause | 1.27.5 | 2026-12-08 |
| [node](https://nodejs.org) | JavaScript | MIT | 26.15.1 | 2026-12-17 |
| [asyncio](https://www.python.org) | Python | PSF-2.0 | 3.15.3 | 2026-12-08 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| libuv 1.51.0 | 2025-04-25 |  |  |
| libuv 1.52.1 | 2026-03-06 | memory −1 %, size +1 % | 1.52.0 shrank the table of file descriptors on Windows from 2592 KB to 162 KB; nothing about the speed of sockets. [source](https://github.com/libuv/libuv/blob/v1.53.0/ChangeLog) |
| libuv 1.53.0 | 2026-09-24 | size +1 % | Nothing about the speed, memory or size of sockets on Windows. [source](https://github.com/libuv/libuv/blob/v1.53.0/ChangeLog) |
| tokio 1.46.0 | 2025-07-02 |  |  |
| tokio 1.53.0 | 2026-07-17 | none beyond the noise | Faster AtomicWaker wake (1.47.0), less code for Timeout (1.48.0); 1.52.0 sharded the queue of spawn_blocking and 1.52.1 took that back. [source](https://github.com/tokio-rs/tokio/blob/tokio-1.55.1/tokio/CHANGELOG.md) |
| tokio 1.55.1 | 2026-12-27 | size +2 % | 1.54.0 added an opt-in sharded queue for spawn_blocking; nothing about the speed of sockets. [source](https://github.com/tokio-rs/tokio/blob/tokio-1.55.1/tokio/CHANGELOG.md) |
| tokio-multi 1.46.0 | 2025-07-02 |  |  |
| tokio-multi 1.53.0 | 2026-07-17 | none beyond the noise | Faster AtomicWaker wake (1.47.0), less code for Timeout (1.48.0); 1.52.0 sharded the queue of spawn_blocking and 1.52.1 took that back. [source](https://github.com/tokio-rs/tokio/blob/tokio-1.55.1/tokio/CHANGELOG.md) |
| tokio-multi 1.55.1 | 2026-12-27 | size +2 % | 1.54.0 added an opt-in sharded queue for spawn_blocking; nothing about the speed of sockets. [source](https://github.com/tokio-rs/tokio/blob/tokio-1.55.1/tokio/CHANGELOG.md) |
| mio 1.0.3 | 2024-11-29 |  |  |
| mio 1.2.2 | 2026-07-13 | none beyond the noise | Nothing about the speed, memory or size of sockets. [source](https://github.com/tokio-rs/mio/blob/master/CHANGELOG.md) |
| mio 1.2.6 | 2026-12-11 | none beyond the noise | 1.2.5 rewrote named pipes on Windows, a little faster; nothing about sockets. [source](https://github.com/tokio-rs/mio/blob/master/CHANGELOG.md) |
| go 1.24.13 | 2026-02-04 |  |  |
| go 1.27.5 | 2026-12-08 | size +9 % | 1.26 made the Green Tea garbage collector the default (10 to 40 % less collection work); 1.27 allocates small objects faster and its programs are about 60 KB larger. [source](https://go.dev/doc/go1.27) |
| node 22.12.0 | 2024-12-02 |  |  |
| node 26.15.1 | 2026-12-17 | tcp −23 %, flood −27 %, memory +8 % | V8 went from 12.4 to 14.6 and libuv from 1.49.1 to 1.52.1. [source](https://nodejs.org/dist/index.json) |
| asyncio 3.13.1 | 2024-12-03 |  |  |
| asyncio 3.15.3 | 2026-12-08 | flood −10 %, memory −1 % | 3.14 made asyncio 10 to 20 % faster on its standard benchmarks, with less memory. [source](https://docs.python.org/3/whatsnew/3.14.html) |

</details>

## web: HTTP and WebSocket

Every server answers the same requests with 1 KB and echoes the same WebSocket messages, over real sockets. Go serves on all processors, as does hyper in one of its settings, the others on one thread, and CPU is the sum of all threads. With 32 connections or more ours pauses for half a millisecond between two looks at them to save CPU on Windows, see evloop. That makes its answers later than those of the others, by more than the pause itself: read the CPU of a message together with its delay.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/web-dark.svg"><img alt="web: HTTP and WebSocket: our numbers after each change, next to other implementations" src="benchmark/charts/web-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | A request on a kept connection, µs of CPU | A request on a new connection, µs of CPU | A WebSocket message of 640 bytes, µs of CPU | Its delay, median, µs | Memory for one of 1000 idle WebSockets, KB | Memory with 100 busy WebSockets, MB | From start to the first answer, ms | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 13.5 (13.3 to 13.7) | 61.9 (61.3 to 73.0) | 21.7 (21.4 to 22.4) | 628 (604 to 637) | 0.90 (0.90 to 0.90) | 0.74 (0.74 to 0.74) | 18.9 (17.5 to 30.8) | 0.38 |
| hyper 1.13.1 | 16.6 (16.4 to 17.3) | 63.7 (60.0 to 66.1) | 26.3 (25.9 to 27.6) | 40.0 (40.0 to 41.0) | 6.78 (6.77 to 6.81) | 1.60 (1.40 to 1.60) | 15.7 (9.69 to 18.5) | 0.52 |
| Go net/http 1.27.5 | 89.6 (89.3 to 94.2) | 197 (195 to 204) | 29.4 (29.0 to 30.5) | 41.0 (40.0 to 41.0) | 31.1 (30.9 to 31.2) | 10.3 (10.2 to 11.0) | 20.7 (14.4 to 242) | 6.28 |
| Node.js with ws 26.15.1 | 23.7 (23.2 to 26.0) | 88.0 (85.2 to 89.9) | 33.7 (33.3 to 36.9) | 40.0 (40.0 to 42.0) | 9.53 (9.21 to 9.73) | 28.7 (28.4 to 29.1) | 85.4 (80.2 to 595) |  |
| uWebSockets 20.81.0 | 14.0 (13.8 to 14.2) | 58.8 (57.1 to 62.8) | 19.3 (18.7 to 22.4) | 40.0 (40.0 to 41.0) | 1.18 (1.18 to 1.19) | 1.02 (1.00 to 1.04) | 21.0 (16.8 to 60.5) | 0.42 |
| uvicorn 0.58.0 | 82.7 (79.5 to 85.0) | 274 (271 to 284) | 82.3 (79.1 to 89.0) | 83.0 (83.0 to 85.0) | 82.3 (82.2 to 82.4) | 26.6 (26.4 to 26.7) | 275 (267 to 902) |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it. [What we tried and dropped](benchmark/attempts-web.tsv) has the rest.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-28 | [de46cc9](../../../commit/de46cc9) | Add web, which reads and writes HTTP/1.1, WebSocket and SSE |  |
| 2 | 2026-12-28 | [38b4afc](../../../commit/38b4afc) | Read from sockets into a small buffer, and stop after a short read<br>Let a loop listen on more than one address | http −15 %, ws −9 %, memory −6 % |
| 3 | 2026-12-28 | [616019c](../../../commit/616019c) | Ask an app for its deadline once a turn, not after everything that happens |  |
| 4 | 2026-12-29 | [855e004](../../../commit/855e004) | Let a loop with many sockets wait less often on Windows<br>Open and close UDP sockets while the loop runs<br>Hand a datagram to the loop instead of a copy of it<br>Go on to the next datagram after one that is too long | ws −51 %, ws delay +1425 %, size +1 % |
| 5 | 2026-12-29 | [32f3b6f](../../../commit/32f3b6f) | Let an app say how much one connection may bring in a turn<br>Count the pause of a crowded loop as part of its wait, and refuse port 0 |  |
| 6 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn |  |
| 7 | 2026-12-29 | [9659f2a](../../../commit/9659f2a) | Write HTTP answers without formatting strings | size +1 % |
| 8 | 2026-12-29 | [e971a8a](../../../commit/e971a8a) | Read request heads in one pass and make header strings only when asked | http −5 %, size −2 % |
| 9 | 2026-12-29 | [083f405](../../../commit/083f405) | Look for the end of a header name many bytes at a time<br>Look for the end of a header value 32 bytes at a time | size +1 % |
| 10 | 2026-12-29 | [b798507](../../../commit/b798507) | Hold closing connections to their share of a turn too |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/web-versions-dark.svg"><img alt="web: HTTP and WebSocket: the measured versions of every other implementation" src="benchmark/charts/web-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [hyper](https://github.com/hyperium/hyper) | Rust | MIT | 1.13.1 | 2026-12-07 |
| [Go net/http](https://github.com/golang/go) | Go | BSD-3-Clause (github.com/coder/websocket: ISC) | 1.27.5 | 2026-12-08 |
| [Node.js with ws](https://github.com/nodejs/node) | JavaScript | MIT (ws: MIT) | 26.15.1 | 2026-12-17 |
| [uWebSockets](https://github.com/uNetworking/uWebSockets) | C++ | Apache-2.0 | 20.81.0 | 2026-10-26 |
| [uvicorn](https://github.com/Kludex/uvicorn) | Python | BSD-3-Clause | 0.58.0 | 2026-12-16 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| hyper 1.5.0 | 2024-10-15 |  |  |
| hyper 1.10.1 | 2026-05-29 | idle −39 %, memory −19 % | hyper 1.5.1 made parsing of messages that arrive in parts faster, and the paired tungstenite includes the faster message reading of 0.25. [source](https://github.com/hyperium/hyper/blob/master/CHANGELOG.md) |
| hyper 1.13.1 | 2026-12-07 | http new −6 % |  |
| Go net/http 1.24.0 | 2025-02-11 |  |  |
| Go net/http 1.26.0 | 2026-02-10 | idle −5 %, memory −14 %, size +5 % | The Green Tea garbage collector became the default, with 10 to 40 % less collection overhead expected. [source](https://go.dev/doc/go1.26) |
| Go net/http 1.27.5 | 2026-12-08 | size +3 % | 1.27 made small allocations up to 30 % cheaper (about 1 % overall) and the binary about 60 KB larger. [source](https://go.dev/doc/go1.27) |
| Node.js with ws 22.12.0 | 2024-12-03 |  |  |
| Node.js with ws 24.18.0 | 2026-06-23 | ws delay +46 %, memory +25 % |  |
| Node.js with ws 26.15.1 | 2026-12-17 | http −36 %, http new −21 %, ws −19 %, ws delay −33 %, idle +6 % |  |
| uWebSockets 20.72.0 | 2025-01-28 |  |  |
| uWebSockets 20.78.0 | 2026-05-31 | none beyond the noise | 20.76.0 added preallocation for request bodies and a cache of the remote address, neither used here. [source](https://github.com/uNetworking/uWebSockets/releases) |
| uWebSockets 20.81.0 | 2026-10-26 | size +1 % |  |
| uvicorn 0.34.0 | 2024-12-15 |  |  |
| uvicorn 0.49.0 | 2026-06-03 | ws −23 %, ws delay −20 %, idle −9 %, memory −2 % | 0.35.0 added the websockets-sansio implementation and 0.46.0 collects incoming messages in a bytearray there. [source](https://github.com/Kludex/uvicorn/blob/master/CHANGELOG.md) |
| uvicorn 0.58.0 | 2026-12-16 | http −6 % | 0.50.0 made sansio the default and stopped copying the payload of single-frame messages. [source](https://github.com/Kludex/uvicorn/blob/master/CHANGELOG.md) |

</details>

## voice and studio: a whole voice agent

Every program takes the same calls, 5 at a time, and answers each question through the same speech recognition, language model and speech synthesis. Pipecat and LiveKit Agents also ran with a light setting, and the cheaper of the two counts. The light Pipecat hears speech by its loudness, as ours does, where the others use a neural network, and the light LiveKit Agents keeps one job waiting for a call instead of one for each processor. The LiveKit server that LiveKit Agents needs is not in its numbers. [The report](benchmark.md) says more, and [here](benchmark/tracking.md#the-voice-agent) is what we found out about the memory of LiveKit Agents 1.6.5.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/agent-dark.svg"><img alt="voice and studio: a whole voice agent: our numbers after each change, next to other implementations" src="benchmark/charts/agent-light.svg"></picture>

The median of the five trials that other programs disturbed least, with the lowest and the highest in brackets. Measured on [Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro](#the-computer).

|  | A call over WebRTC, % of a core | A call over WebSocket, % of a core | Memory in 5 calls, WebRTC, MB | Memory in 5 calls, WebSocket, MB | Memory while it waits, MB | Start, ms | Delay of the answer, WebRTC, ms | Delay of the answer, WebSocket, ms | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 0.35 (0.31 to 0.38) | 0.25 (0.23 to 0.28) | 3.11 (2.83 to 3.28) | 2.15 (2.07 to 2.19) | 0.61 (0.60 to 0.61) | 24.6 (18.1 to 45.3) | 625 (625 to 627) | 613 (608 to 616) | 2.04 |
| Pipecat 1.19.0 | 8.13 (8.06 to 8.40) | 3.37 (3.34 to 3.49) | 132 (132 to 133) | 101 (101 to 102) | 87.8 (87.8 to 88.3) | 2071 (2015 to 2301) | 769 (766 to 773) | 628 (627 to 629) |  |
| LiveKit Agents 1.9.7 | 9.60 (9.46 to 10.8) |  | 486 (485 to 486) |  | 433 (433 to 434) | 3317 (3222 to 4619) | 821 (819 to 860) |  |  |
| TEN Framework 0.11.77 |  | 3.16 (3.16 to 3.17) |  | 118 (117 to 118) | 110 (109 to 110) | 1621 (1542 to 3114) |  | 631 (628 to 635) |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. Where a row has several changes, it is that of all of them. A commit that comes twice was measured again in a later session, to compare the next change with it.

|  | Date | Commit | Change | Effect |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-28 | [8ba6ff8](../../../commit/8ba6ff8) | Keep calls that change address late or lose their TCP connection |  |
| 2 | 2026-12-28 | [f675411](../../../commit/f675411) | Convert sample rates eight samples at a time<br>Keep the slowest WebRTC tests away from the time limit | webrtc −29 %, memory webrtc +8 %, memory websocket +7 % |
| 3 | 2026-12-28 | [61da215](../../../commit/61da215) | Decode Opus at 16 kHz, which is all that a call hears | webrtc −27 % |
| 4 | 2026-12-28 | [10e4c8f](../../../commit/10e4c8f) | Encode Opus from 16 kHz, without converting to 48 kHz first<br>Read Opus symbols without dividing, and filter SILK twelve taps at once | webrtc −17 % |
| 5 | 2026-12-28 | [ebddd3a](../../../commit/ebddd3a) | Search Opus pulses eight lines at once, and number them with one table |  |
| 6 | 2026-12-28 | [38b4afc](../../../commit/38b4afc) | Read from sockets into a small buffer, and stop after a short read | memory websocket −7 %, idle −6 % |
| 7 | 2026-12-28 | [8397971](../../../commit/8397971) | Keep a running conversation on the heap instead of moving 4 KB for each packet | idle −8 % |
| 8 | 2026-12-28 | [583cd58](../../../commit/583cd58) | Let go of a recording once it is transcribed, and of a reply's audio once it is over | memory webrtc −61 %, memory websocket −68 %, delay websocket −1 % |
| 9 | 2026-12-29 | [6b55b76](../../../commit/6b55b76) | Take 26 KB out of a program with small helpers of our own<br>Hand a datagram to the loop instead of a copy of it<br>Compute the checksum of a full SCTP packet in three parts at once<br>Encrypt SRTP's old profile two AES blocks at a time with byte shuffles<br>Hash the HMAC pads of SRTP's old profile once for each key<br>Add SRTP and SRTCP with AEAD_AES_128_GCM (RFC 7714)<br>Say where P-256's constant-time code ends, and which functions carry RustCrypto's steps<br>Take ECDH's scalar five bits at a time with signed digits<br>Verify P-256 signatures with one joint multiplication that may take its own time<br>Make multiples of the P-256 generator with a signed comb<br>Invert in the P-256 fields with far fewer multiplications<br>Multiply in the P-256 field with a reduction made for its prime, and square with fewer products<br>Keep what SCTP waits for in sorted lists instead of trees and maps<br>Make X25519 public keys without a table of 28 KB<br>Compute the checksums of SCTP and STUN with small tables<br>Open a data channel whose answer has zeros behind it, as Pion sends<br>Let data take the SACK along, and answer packets that came together with one<br>Drop an unused constant and correct a comment in the Opus encoder<br>Decode the seams between Opus modes as libopus does<br>Go on to the next datagram after one that is too long<br>Ask an app for its deadline once a turn, not after everything that happens | size −10 % |
| 10 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn<br>Keep strangers from crowding out the clients of the TURN server<br>Let an app say how much one connection may bring in a turn<br>Count the pause of a crowded loop as part of its wait, and refuse port 0<br>Write the TURN server's attributes with the shared helper<br>Add a TURN server program<br>Tell whether a client of the TURN server has an allocation<br>Let a loop with many sockets wait less often on Windows<br>Make the TURN server cheaper per packet and per allocation<br>Test that a channel number that was never bound is dropped<br>Add a Sans-I/O TURN server<br>Open and close UDP sockets while the loop runs<br>Protect no packet that gets too long for the other side to take<br>Take a message in any number of pieces, and keep packets under 1280 bytes |  |
| 11 | 2026-12-29 | [083f405](../../../commit/083f405) | Look for the end of a header name many bytes at a time<br>Look for the end of a header value 32 bytes at a time<br>Read request heads in one pass and make header strings only when asked<br>Write HTTP answers without formatting strings<br>Rotate and reorder the inverse MDCT in one loop<br>Convert 16 kHz to 48 kHz 2.7 times as fast<br>Decode CELT faster with a four-lane inverse FFT |  |
| 12 | 2026-12-29 | [c3ba071](../../../commit/c3ba071) | Read the encoder's FFT result where it lies<br>Split the pulse counts of SILK in one loop<br>Limit decoded Opus samples eight at a time<br>Share one scratch buffer among the short blocks of a CELT frame<br>Scale CELT bands in place instead of in a second buffer<br>Divide once per symbol in the Opus range decoder<br>Filter three samples at once when CELT decodes to 16 kHz<br>Run the whole CELT inverse MDCT in vectors<br>Read CELT pulses faster by skipping runs of zeros |  |
| 13 | 2026-12-29 | [dc8110d](../../../commit/dc8110d) | Move the CELT history along when a lost frame is made of noise<br>Know the TURN server's own addresses behind a NAT and behind NAT64<br>Finish SCTP messages without a look at everything else that waits<br>Hold closing connections to their share of a turn too |  |
| 14 | 2026-12-30 | [e28fe52](../../../commit/e28fe52) | End recovery with the last chunk that went out, whatever expired behind it<br>End recovery with the last chunk that had gone out<br>Give up a message when it is lost, and offer every packet the SACK<br>Send one packet after a timeout, and control chunks before data<br>Fill the packet that the end of a long message leaves half empty<br>Fold the checksum of long packets without tables |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/agent-versions-dark.svg"><img alt="voice and studio: a whole voice agent: the measured versions of every other implementation" src="benchmark/charts/agent-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | --- | --- | --- | --- |
| [Pipecat](https://github.com/pipecat-ai/pipecat) | Python | BSD-2-Clause | 1.19.0 | 2026-12-18 |
| [LiveKit Agents](https://github.com/livekit/agents) | Python | Apache-2.0 | 1.9.7 | 2026-12-22 |
| [TEN Framework](https://github.com/TEN-framework/ten-framework) | C, Python | Apache-2.0 with conditions | 0.11.77 | 2026-11-24 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | --- | --- | --- |
| Pipecat 0.0.98 | 2025-12-17 |  |  |
| Pipecat 1.4.0 | 2026-06-17 | websocket +7 %, memory webrtc +6 %, memory websocket +6 %, idle +3 %, delay webrtc −5 %, delay websocket −7 % | 1.3.0 allocates less per frame in the model that finds the end of a turn and resamples for it with less work. [source](https://github.com/pipecat-ai/pipecat/blob/main/CHANGELOG.md) |
| Pipecat 1.19.0 | 2026-12-18 | webrtc −17 %, websocket −29 %, memory webrtc −35 %, memory websocket −37 %, idle −30 %, start −29 % | 1.8.0 cut the import time of a voice bot roughly in half and dropped SciPy, 1.11.0 reduced memory work per frame and 1.17.0 stopped building trace messages that nobody reads. [source](https://github.com/pipecat-ai/pipecat/blob/main/CHANGELOG.md) |
| LiveKit Agents 1.3.6 | 2025-12-03 |  |  |
| LiveKit Agents 1.6.5 | 2026-07-09 | memory webrtc +2303 %, idle +706 %, start +51 %, delay webrtc +9 % | 1.4.2 fixed memory leaks in the process pool and 1.5.2 buffers less speech before it sends it. [source](https://github.com/livekit/agents/releases) |
| LiveKit Agents 1.9.7 | 2026-12-22 | webrtc −23 %, memory webrtc −91 %, idle −48 % | 1.8.2 preloads libraries before it forks, which starts up to 800 ms faster where there is fork, and 1.9.5 keeps less of each call in memory. [source](https://github.com/livekit/agents/releases) |
| TEN Framework 0.11.44 | 2025-12-15 |  |  |
| TEN Framework 0.11.66 | 2026-05-26 | websocket −10 %, delay websocket −1 % |  |
| TEN Framework 0.11.77 | 2026-11-24 | memory websocket −6 % | Its release notes since 0.11.66 name no work on speed, memory or size, except one fix that also says optimize, without a number. [source](https://github.com/TEN-framework/ten-framework/releases) |

</details>
