# How fast each library is, how it got there, and how the others develop

This page is written by `node tools/bench/track.mjs` from [the histories](benchmark/history). Don't edit it by hand. [How it is measured](benchmark/tracking.md) says what the numbers mean and how to add to them.

aorta is an experiment in a young language, and nobody has audited its cryptography. If you are looking for a library for a commercial product, read this page as a comparison of the others: each part has their languages, licenses and releases, and shows whether new versions got cheaper.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/overview-dark.svg"><img alt="aorta in percent of the best other implementation, for each library and measure" src="benchmark/charts/overview-light.svg"></picture>

## evloop: the event loop

Every program is an echo server on 127.0.0.1 over TCP and UDP, under the same clients, and the CPU of all its threads counts. On Windows ours waits with WSAPoll, all that the standard library of Blood has, which looks at every socket each time. With 32 sockets or more it therefore pauses for up to half a millisecond between two waits: less CPU for more delay, so read the two together.

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/evloop-dark.svg"><img alt="evloop: the event loop: our numbers after each change, next to other implementations" src="benchmark/charts/evloop-light.svg"></picture>

The median of all trials, with the lowest and the highest in brackets. Measured on Intel(R) Core(TM) i7-10700F CPU @ 2.90GHz, Windows 11 Pro.

|  | Short messages, 100 connections, µs of CPU per message | Their delay, median, µs | Their delay, 99 %, µs | As fast as they come back, 50 connections, µs of CPU per message | Datagrams, 100 senders, µs of CPU per datagram | Memory for one of 1000 idle connections, KB | Size of the program, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **aorta** | 45.0 (26.8 to 55.3) | 709 (665 to 735) | 1408 (1264 to 1487) | 20.0 (18.3 to 20.1) | 33.4 (26.0 to 38.3) | 0.62 (0.62 to 0.63) | 0.28 |
| libuv 1.53.0 | 37.2 (28.8 to 42.9) | 78.0 (47.0 to 83.0) | 144 (110 to 497) | 18.2 (16.9 to 18.9) | 29.6 (21.0 to 33.4) | 0.82 (0.82 to 0.82) | 0.22 |
| tokio 1.55.1 | 52.1 (48.1 to 54.9) | 78.0 (76.0 to 80.0) | 194 (162 to 268) | 21.2 (16.8 to 27.1) | 40.8 (25.8 to 43.9) | 1.60 (1.60 to 1.61) | 0.31 |
| tokio-multi 1.55.1 | 50.7 (35.6 to 58.1) | 78.0 (41.0 to 80.0) | 113 (107 to 195) | 45.4 (41.3 to 49.5) | 36.5 (25.7 to 43.7) | 1.64 (1.58 to 1.65) | 0.37 |
| mio 1.2.6 | 39.2 (22.8 to 44.4) | 77.0 (39.0 to 79.0) | 145 (94.0 to 195) | 17.1 (16.2 to 22.9) | 30.5 (25.5 to 33.1) | 0.70 | 0.24 |
| go 1.27.5 | 41.6 (36.0 to 52.5) | 74.0 (65.0 to 79.0) | 117 (111 to 134) | 36.7 (29.0 to 40.0) | 33.4 (28.6 to 35.2) | 15.5 (15.3 to 15.6) | 1.88 |
| node 26.15.1 | 46.4 (36.5 to 50.7) | 76.0 (55.0 to 78.0) | 123 (109 to 254) | 22.3 (16.2 to 28.6) | 43.4 (40.0 to 56.2) | 4.17 (4.01 to 4.26) |  |
| asyncio 3.15.3 | 87.0 (54.7 to 98.7) | 114 (62.0 to 119) | 269 (129 to 391) | 39.8 (30.6 to 50.4) | 75.2 (71.3 to 90.4) | 66.4 (66.4 to 66.5) |  |

<details><summary>What we changed</summary>

An effect is named where the trials before and after the change don't overlap. A commit that comes twice was measured again in a later session, to compare the next change with it.

|  | Date | Commit | Change | Effect |
| --- | ---: | ---: | ---: | ---: |
| 1 | 2026-12-28 | [abd5bc2](../../../commit/abd5bc2) | Let a loop listen on more than one address |  |
| 2 | 2026-12-28 | [38b4afc](../../../commit/38b4afc) | Read from sockets into a small buffer, and stop after a short read |  |
| 3 | 2026-12-28 | [616019c](../../../commit/616019c) | Ask an app for its deadline once a turn, not after everything that happens |  |
| 4 | 2026-12-29 | [6433f14](../../../commit/6433f14) | Hand a datagram to the loop instead of a copy of it |  |
| 5 | 2026-12-29 | [b925af8](../../../commit/b925af8) | Open and close UDP sockets while the loop runs | size +1 % |
| 6 | 2026-12-29 | [855e004](../../../commit/855e004) | Let a loop with many sockets wait less often on Windows | tcp −40 %, tcp delay +907 %, tcp delay 99 +1106 %, size +1 % |
| 7 | 2026-12-29 | [e03bad8](../../../commit/e03bad8) | Count the pause of a crowded loop as part of its wait, and refuse port 0 |  |
| 8 | 2026-12-29 | [32f3b6f](../../../commit/32f3b6f) | Let an app say how much one connection may bring in a turn |  |
| 9 | 2026-12-29 | [1fe077e](../../../commit/1fe077e) | Never read more than its share from a connection in one turn |  |
| 10 | 2026-12-29 | [b798507](../../../commit/b798507) | Hold closing connections to their share of a turn too |  |

</details>

### The others, version by version

<picture><source media="(prefers-color-scheme: dark)" srcset="benchmark/charts/evloop-versions-dark.svg"><img alt="evloop: the event loop: the measured versions of every other implementation" src="benchmark/charts/evloop-versions-light.svg"></picture>

|  | Written in | License | Newest measured | Released |
| --- | ---: | ---: | ---: | ---: |
| [libuv](https://github.com/libuv/libuv) | C | MIT | 1.53.0 | 2026-09-24 |
| [tokio](https://github.com/tokio-rs/tokio) | Rust | MIT | 1.55.1 | 2026-12-27 |
| [tokio-multi](https://github.com/tokio-rs/tokio) | Rust | MIT | 1.55.1 | 2026-12-27 |
| [mio](https://github.com/tokio-rs/mio) | Rust | MIT | 1.2.6 | 2026-12-11 |
| [go](https://go.dev) | Go | BSD-3-Clause | 1.27.5 | 2026-12-08 |
| [node](https://nodejs.org) | JavaScript | MIT | 26.15.1 | 2026-12-17 |
| [asyncio](https://www.python.org) | Python | PSF-2.0 | 3.15.3 | 2026-12-08 |

<details><summary>Every version, and what its changelog says about speed, memory and size</summary>

|  | Released | Effect against the version before | Changelog |
| --- | ---: | ---: | ---: |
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
| node 26.15.1 | 2026-12-17 | memory +11 % | V8 went from 12.4 to 14.6 and libuv from 1.49.1 to 1.52.1. [source](https://nodejs.org/dist/index.json) |
| asyncio 3.13.1 | 2024-12-03 |  |  |
| asyncio 3.15.3 | 2026-12-08 | memory −1 % | 3.14 made asyncio 10 to 20 % faster on its standard benchmarks, with less memory. [source](https://docs.python.org/3/whatsnew/3.14.html) |

</details>
