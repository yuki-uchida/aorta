# TURN server benchmark

`apps/turn`, a TURN server on `lib/rtc`, against five others, on 29 and 30 December 2026: how much processor time and memory a relay needs, and how large the program is. The computer has an Intel Core i7-10700F, 32 GB of memory and Windows 11. [performance.md](performance.md) has the older versions of every server, what each of our changes did, and the ranges of the newest measurement. [turn/](benchmark/turn/README.md) has every trial and how it was checked.

## Results

| | Audio over channels, µs per packet | Audio in indications, µs per packet | As much as goes through, ms per MB | Lost in that, % | A new relay, ms | Memory for a relay, KB | Size, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| aortum | **13.2** | **13.2** | **7.05** | 2.63 | **0.18** | **1.08** | 0.45 |
| coturn 4.19.2 | 25.2 | 27.3 | **7.11** | **0.00** | 0.46 | 23.7 | 7.45 |
| libjuice 1.7.6 | 59.1 | 59.9 | 8.64 | **0.00** | 0.26 | 6.33 | **0.22** |
| webrtc-rs 0.17.5 | 25.0 | 26.7 | 8.67 | **0.00** | 1.07 | 75.1 | 1.03 |
| Pion 5.1.5 | 22.1 | 26.4 | 11.4 | **0.00** | 0.40 | 25.0 | 4.00 |
| node-turn 0.0.6 |  | 54.8 |  |  |  |  |  |

- **CPU** is the time that all threads of the server were running, Windows' own work for its sockets included.
- **Memory for a relay** is what 1000 relays that carry nothing add, divided by 1000.
- **Size** is one program without anything to install next to it. node-turn needs Node, so it has no size here.
- libjuice is the engine of the TURN server violet. It has a program built for speed and one built for size, and Pion ran with small and with large socket buffers. Each number is from the better one. Ours is the same program in every column.

aortum needed the least for audio, for a new relay and in memory. For bulk data it is level with coturn, and it is not the smallest.

- **Audio** takes 40 % less than with Pion, the next best, and about half as much as with coturn. We pay for that with delay: over channels, half of the packets need 0.58 ms for the way through the server, and 99 of 100 need 1.17 ms. With all others it is 0.06 and 0.11 ms. Our first version was as quick as they are and needed 39 µs for a packet, more than all of them but libjuice and node-turn.
- **As much as goes through** costs about the same as with coturn: 7.05 ms (6.92 to 7.14) against 7.11 (6.95 to 7.60). But ours lost 2.6 % of the packets, and coturn, libjuice and webrtc-rs lost none. Pion lost 1 % with the socket buffers that Windows gives, and none with larger ones.
- **A new relay** costs 31 % less than with libjuice and less than half of what it costs the others.
- **Memory for a relay** is a sixth of what libjuice needs. Before the first client, ours has 0.6 MB, libjuice 1.1, webrtc-rs 1.3, Pion 2.2, coturn 8.9 and node-turn 16.
- **Size** is twice that of libjuice, which is written in C. A Blood program that does nothing has 0.11 MB already.

**Measured again.** After a later fix in `lib/rtc` our server took turns with the newest version of each of the others once more, on the evening of 30 December. Our numbers were 12.5, 12.8, 7.04, 2.79, 0.18, 1.08 and 0.45, in the order of the table, and nothing above changed: bulk data was level with coturn again, 7.04 ms (6.97 to 7.19) against 7.38 (7.19 to 8.40).

## If you need one of the others

Blood is too young for a product, so these numbers are also meant to help you choose among the others. A change is named here if the trials of the two versions don't overlap, and [performance.md](performance.md) has them all.

| | What stands out | What newer versions changed |
| --- | --- | --- |
| coturn | Bulk data costs the least | From 4.7.0 to 4.19.2 only memory and size moved, by a few percent |
| libjuice | The smallest program, the cheapest new relay and the least memory. Audio costs more than twice as much as with the other three | 1.7.2 made a new relay 2 % cheaper than 1.5.9. The trials of 1.7.6 overlap with both |
| webrtc-rs | Audio costs about as much as with coturn | 0.17.5 needs 75 KB for a relay instead of 12, and three times the processor time to make one. Its receive buffer for each relay grew from 1500 to 65535 bytes |
| Pion | Audio over channels costs the least | 5.0.10 needs 9 % more for indications, 21 % more for a new relay and 15 % more memory than 4.0.1. The trials of 5.1.5 overlap with 5.0.10 |
| node-turn | It can't use channels with a client that follows the RFC, see below | Nothing in its three releases from 2018 to 2020 |

What follows is our opinion and not a measurement. For a server of its own, take coturn: it has TLS, IPv6 and quotas, and many years on the public internet behind it. If the TURN server should be part of your Go or Rust program, Pion's and webrtc-rs's libraries are made for that. With coturn, a hundred clients with audio kept a quarter of one core busy, so processor time will rarely decide. Bandwidth will.

## The same work for everyone

One load program plays all clients and all their peers, on 127.0.0.1, and checks every packet that comes through. Each client logs in with a password, as RFC 8656 says.

| Work | What happens |
| --- | --- |
| Audio over channels | 100 clients, each with a packet of 120 bytes both ways every 20 ms, for 5 s |
| Audio in indications | The same without channels, as a call begins |
| As much as goes through | 100 clients that each keep 16 packets of 1200 bytes on their way, for 3 s |
| A new relay | Relays that are made, carry one packet each way and are given up again, for 3 s |
| Waiting relays | 1000 relays that carry nothing |

A trial of audio counts only if at most one packet in a hundred got lost.

| | Version | Built with | Good to know |
| --- | --- | --- | --- |
| aortum | commit `49cb7a4` | Blood 0.0.25, `--opt s --lto full` | one thread |
| coturn | 4.19.2 | MSVC 14.44, libevent, OpenSSL, without databases and Prometheus | the usual choice, made for Linux. 16 threads that relay and 9 that check passwords |
| libjuice | 1.7.6 | MSVC 14.44 | its server in a small program of ours, because violet, the server that its author made of it, needs POSIX. One thread |
| webrtc-rs | `turn` 0.17.5 | Rust 1.96, Tokio | the library's server in a small program of ours |
| Pion | `turn` 5.1.5 | Go 1.27.5, `GOAMD64=v3` | its simple server, once with the socket buffers that Windows gives and once with 4 MB |
| node-turn | 0.0.6 | Node 24 | only the audio in indications counts, see below |

**turn-rs 4.1.5 is missing**, because it does something else: it relays between two of its own clients only, and answers 403 for every other peer. So it can't do this work.

**node-turn has one number**, because the other work uses channels. It doesn't sign its answer when a client binds one (`lib/methods/channelBind.js` leaves out the MESSAGE-INTEGRITY), and a client has to ignore an answer without a signature (RFC 8489, section 9.2.5).

## What our server is worse at

- **Delay.** With 32 or more sockets on Windows it waits half a millisecond between two looks at them. That took two thirds off the cost of audio, and it raised the 99 % delay for the way through from 0.11 to 1.17 ms. The others could make the same trade.
- **Bursts.** Windows holds 64 KB for a socket, and what comes on top is lost: 2.6 % when a hundred clients send as much as they can. Others ask for more with `setsockopt`, which Blood's standard library doesn't have and which would need C code. TCP inside slows down then, and calls hide it, but a relay for bulk data should not lose it.
- **One processor.** When one core is full, ours is full, at 139 MB/s in this test. Pion and webrtc-rs used more than one and moved 156. coturn stayed at one core here and moved 141, but on Linux it can use all.
- **Missing parts.** No TLS, no IPv6 for clients, no limits for bandwidth or for requests a second, no statistics. An answer to a stranger can be up to four times as long as the question. [design.md](design.md) has the rest of the list.
- **Nobody has audited it.** coturn has run on the public internet for more than ten years.

## What to keep in mind

- **Windows isn't where TURN servers live.** coturn polls with `select` here and with `epoll` on Linux, and it can't share one port between its threads. Its numbers here say little about coturn on Linux.
- **coturn refuses a port for a second** after a relay on it has ended. A trial in which a new relay met that was made again.
- **webrtc-rs stopped reading** when one client closed its socket, because Windows reports that as an error of the shared socket. We turned that report off in our program around it.
- **Other programs ran on the computer.** A trial that they disturbed was made again, as [tracking.md](benchmark/tracking.md) says. Still, only numbers whose ranges don't overlap should be called different.

## Repeat it

```sh
cd tools/bench
export BENCH_WORK=$PWD/work
export BENCH_MACHINE="my computer"   # a new name, so that every version is measured and not only what is new
node track.mjs build turn     # downloads and builds every version of the others
node track.mjs run turn       # measures, and writes docs/performance.md
node table.mjs ../../docs/benchmark/turn/trials.jsonl   # the medians and ranges of our trials again
```

It needs the same tools as [the WebRTC benchmark](benchmark-webrtc.md).
