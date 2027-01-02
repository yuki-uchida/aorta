# <img src="docs/brand/icon.png" width="40" height="40" align="center" alt=""> aortum

The parts of a voice AI agent, written in [Blood](https://github.com/anomalyco/blood): a runtime, HTTP and WebSocket, WebRTC, audio processing, a conversation engine and a visual builder.

> [!WARNING]
> aortum is a research project. **Do not use it in production or expose it to the public internet.**
>
> aortum uses Blood's standard library for cryptography and includes its own implementations of DTLS, AES-CM and P-256.
>
> - The cryptographic implementations have not undergone an independent security audit.
> - aortum does not claim FIPS 140-3 validation or JCMVP certification.

- **Pure Blood.** No C code and no FFI, unless you [turn on AWS-LC](#p-256-of-aws-lc). Only the pages that run in a browser are HTML, CSS and JavaScript, and they use no outside library either.
- **No dependencies.** The libraries need nothing but Blood's standard library, which also has the building blocks of the cryptography, such as AES, SHA-256 and X25519. There is nothing else to download, to review or to keep up to date.
- **Sans-I/O.** Five of the six libraries never touch the network, the clock, the files or a source of randomness. Their packages have no right to, and no function asks its caller for it. You pass in the bytes that arrived and the time, and get back the bytes to send and what happened. So they fit any runtime, and their tests need no sockets and no waiting. `evloop` is the one that talks to the OS.
- **Independent of each other.** No library knows another one. What crosses a border is a standard type such as `[u8]`, `[f32]` or `str`. Take one and leave the rest.
- **Built for bytes from strangers.** Everything that a peer can fill has a limit, and bad input becomes an error value instead of stopping the program.

`sh tools/check.sh` fails when a change breaks one of the first four.

| Library | What it does |
| --- | --- |
| `lib/evloop` | Listens and connects over TCP and UDP, and keeps the time. The only part that touches the OS |
| `lib/web` | Reads and writes HTTP/1.1, WebSocket and SSE |
| `lib/rtc` | WebRTC with browsers and SFUs: audio tracks, data channels, TURN client and server (ICE, DTLS, SRTP, SCTP) |
| `lib/sound` | Opus, G.722, G.711, resampling, speech detection, WAV |
| `lib/voice` | Turns, interruptions, history, and the format of requests to language models, speech recognition and speech synthesis |
| `lib/studio` | The format of a conversation flow, and its checks, runner and editor |

[docs/design.md](docs/design.md) explains the ideas and the APIs, [docs/benchmark.md](docs/benchmark.md) measures its speed and memory against Pipecat, LiveKit Agents and TEN Framework, [docs/benchmark-webrtc.md](docs/benchmark-webrtc.md) compares its WebRTC with nine other libraries, [docs/benchmark-turn.md](docs/benchmark-turn.md) its TURN server with five others, [docs/todo.md](docs/todo.md) lists what is left to improve, and [AGENTS.md](AGENTS.md) says how to work in this repository.

## P-256 of AWS-LC

A program that uses `lib/rtc` can take its P-256 from [AWS-LC](https://github.com/aws/aws-lc) instead of ours. It is off by default, and then nothing of it is built or linked. To turn it on, a program depends on `optional/awslc`, provides `awslc.P256` and calls the functions whose names end in `_with`. `apps/parrot` and `apps/studio` can't turn it on yet. We have built it on macOS only.

```sh
sh tools/awslc.sh              # builds AWS-LC once, with git, cmake, ninja and a C compiler
blood run awslc_check.main     # compares it with ours
```

It replaces the signatures of DTLS and certificates and the P-256 key exchange. X25519, AES, SHA-256 and HMAC still come from Blood's standard library, AES-CM, DTLS itself and the code that reads a certificate and checks its public key are still ours, and it is not a FIPS build. So the warning above holds with AWS-LC too. [docs/design.md](docs/design.md) shows the code that turns it on.

## How fast it is

[docs/performance.md](docs/performance.md) has the numbers behind these charts, and [docs/benchmark/tracking.md](docs/benchmark/tracking.md) says how they are measured and how to add to them.

<!-- performance: written by tools/bench/track.mjs -->
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/overview-dark.svg"><img alt="aortum in percent of the best other implementation, for each library and measure" src="docs/benchmark/charts/overview-light.svg"></picture>

For each library, one chart shows what every change did to our numbers, and one shows the versions of the others.

<details><summary>rtc: WebRTC calls</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/rtc-dark.svg"><img alt="rtc: WebRTC calls: our numbers after each change, next to other implementations" src="docs/benchmark/charts/rtc-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/rtc-versions-dark.svg"><img alt="rtc: WebRTC calls: the measured versions of every other implementation" src="docs/benchmark/charts/rtc-versions-light.svg"></picture>

</details>
<details><summary>rtc: TURN server</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/turn-dark.svg"><img alt="rtc: TURN server: our numbers after each change, next to other implementations" src="docs/benchmark/charts/turn-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/turn-versions-dark.svg"><img alt="rtc: TURN server: the measured versions of every other implementation" src="docs/benchmark/charts/turn-versions-light.svg"></picture>

</details>
<details><summary>sound: codecs and sample rates</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/sound-dark.svg"><img alt="sound: codecs and sample rates: our numbers after each change, next to other implementations" src="docs/benchmark/charts/sound-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/sound-versions-dark.svg"><img alt="sound: codecs and sample rates: the measured versions of every other implementation" src="docs/benchmark/charts/sound-versions-light.svg"></picture>

</details>
<details><summary>evloop: the event loop</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/evloop-dark.svg"><img alt="evloop: the event loop: our numbers after each change, next to other implementations" src="docs/benchmark/charts/evloop-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/evloop-versions-dark.svg"><img alt="evloop: the event loop: the measured versions of every other implementation" src="docs/benchmark/charts/evloop-versions-light.svg"></picture>

</details>
<details><summary>web: HTTP and WebSocket</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/web-dark.svg"><img alt="web: HTTP and WebSocket: our numbers after each change, next to other implementations" src="docs/benchmark/charts/web-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/web-versions-dark.svg"><img alt="web: HTTP and WebSocket: the measured versions of every other implementation" src="docs/benchmark/charts/web-versions-light.svg"></picture>

</details>
<details><summary>voice and studio: a whole voice agent</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/agent-dark.svg"><img alt="voice and studio: a whole voice agent: our numbers after each change, next to other implementations" src="docs/benchmark/charts/agent-light.svg"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/benchmark/charts/agent-versions-dark.svg"><img alt="voice and studio: a whole voice agent: the measured versions of every other implementation" src="docs/benchmark/charts/agent-versions-light.svg"></picture>

</details>
<!-- end of performance -->

## Run it

You need Blood 0.0.25. Both pages follow the browser's language: Japanese when the browser's first language is Japanese, English for everything else. Messages the server sends to a page follow the request's `Accept-Language` the same way. The builder's `--help` is in English. `--language CODE` is the spoken language told to speech recognition; without it, the session's language (`ja` or `en`) is used.

**The parrot** says back what you say in a slightly higher voice. It needs no API key. Open the URL it prints in a browser and allow the microphone.

```sh
blood run --release parrot.main
```

**The builder** lets you draw a conversation flow and try it on the same page. It saves flows in the `flows` folder.

```sh
blood run --release studio_app.main
```

To use a language model and speech, point it at OpenAI-compatible HTTP servers. It only speaks plain `http://`, so reach a cloud API through a local proxy. Put the API key in the environment variable `STUDIO_AI_KEY`.

```sh
blood run --release studio_app.main -- \
    --ai http://127.0.0.1:11434/v1 --model gemma3 \
    --stt http://127.0.0.1:8000/v1 --stt-model whisper-1 \
    --tts http://127.0.0.1:8001/v1 --tts-model tts-1 --voice alloy
```

`-- --help` lists every option. The pages of both apps open only on your own computer (`127.0.0.1`).

When the builder runs on another computer, forward its port to the same port of yours with SSH. The audio of a call doesn't go through that tunnel. If your network lets no UDP out, start the builder with `--tcp-port PORT` to take calls over TCP too. If the builder's computer can't be reached from outside, give it a TURN server: `--turn turn:192.0.2.1:3478 --turn-user NAME`, with the password in the environment variable `STUDIO_TURN_PASSWORD`.

**The TURN server** passes the packets of WebRTC calls on when the two sides can't reach each other. Give it the address of its computer that clients can reach, and either one user, with the password in the environment variable `TURN_PASSWORD`, or a secret in `TURN_SECRET`, from which your web server makes logins that expire, in the same way as for coturn.

```sh
blood run --release turn.main -- --address 192.0.2.1 --user NAME
```

It listens at port 3478 over UDP and TCP and relays from the UDP ports 49152 to 65535. Clients may only reach the public internet, unless you add `--private-peers`.

## Use one library

Name its folder to add any library to your own project.

```sh
blood pkg add https://github.com/yuki-uchida/aortum --branch main --path lib/sound
```

## Test it

```sh
sh tools/check.sh                  # independence rules, type check, lint and the Blood tests
node --test tools/e2e/*.test.mjs   # runs the apps in a real Chrome; needs Node 24 and Chrome
node tools/e2e/dtls_openssl.mjs    # checks DTLS against OpenSSL
```

We test on Windows 11 with Chrome. We have not run it on Linux or macOS yet.

## License

[MIT](LICENSE). Opus, G.722, G.711 A-law, and parts of AES and P-256 are based on other people's code. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) names the sources.
