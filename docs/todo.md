# To do

Weak points that design discussions and reviews found and that we put off. The ones nearer the top come first.

## studio
- A sentence to say during a `call` (`wait_text`). Now there is silence while the request runs.
- A `model` that only classifies and does not speak (`"speak": false`). `branch` is not enough when there are many ways to say yes and no.
- A warning for a variable that some paths leave unset. Now it passes if any node sets it.
- A warning for a `branch` case that can never be chosen because an earlier one hides it.
- When a language model takes more than 10 seconds to load for the first time, the request times out before the answer comes. Make the wait configurable.
- Secret values. An API key written in `headers` stays in the flow's file. Add `secret` to `inputs` and fill it from the server's environment variables.
- ICE servers for the browser's side of a call, and an address to announce that isn't the one we listen at. Now a builder behind a router needs `--turn`, and a browser that may use only a TURN server can't call.
- Treat a node of an unknown `type` as a problem of that node, so that the file still opens.
- Write down why a flow couldn't be saved. Once, on a busy computer, every save in a test failed from one moment on, and nothing said why. It didn't happen again in 40 more runs.
- After any error the try-out page says "Stopped on an error" (`lib/studio/editor/js/tryout.js`), even when the conversation goes on, such as after one lost transcription. Let `Session` say whether the error ended it.
- An exit that can be taken from anywhere, such as "cancel at any time". Handing over to a person. Detecting an answering machine. Flows as parts of other flows.

## voice
- Ask for the synthesis of up to two sentences ahead. Now it is one at a time, so there are gaps between sentences when synthesis is slower than real time.
- Go on with a reply that a cough or other noise stopped. Now it stays stopped.
- When synthesis fails, play the audio that has already arrived to its end. Now it stops there.

## evloop
- Pausing reads (`pause` and `resume`). Now a peer that sends too fast is cut off at a limit.
- Timers per connection. There is only one `deadline`, so with hundreds of conversations the app's search for the next one gets slow.
- Name resolution. There is no way yet to do it without blocking.
- A peer that keeps reading a little at a time after a close. Every byte it reads extends the 5-second limit, so add a limit on the whole.
- `connect` when all connections are in use. Only accepting makes a connection that is closed and waits for its peer give up its place.
- When the OS has no file left and a connection that is closed and waits for its peer holds one, a new peer waits up to 2 seconds. The loop could close that connection at once, as it does when all places are taken. But when the whole computer is out of files, that may gain nothing.

## rtc
- What [webrtc-interop.md](webrtc-interop.md) lists as missing, in its order.
- Wipe the SRTP keys from memory when a call closes.
- Give up on SCTP when nothing is acknowledged for long (RFC 9260, section 8.1). Now it asks every few seconds until the call ends.
- Say in our answers to checks over an accepted TCP connection where it comes from. Blood can't tell on Windows, so a stand-in address goes there. Browsers don't mind.
- SCTP keeps its congestion window while a data channel is silent, so the first burst afterwards may be too big for a network that has changed (RFC 9260, section 7.2.1, wants it to shrink).
- Until DTLS has its keys, data that forges the peer's address and port can't be told from the real data. The peer's retransmission repairs a forged `ClientHello` or early `Finished`, but if something like a forged certificate arrives first, the call fails to start. Wait for the real retransmission instead of failing.

## sound
- The first 5 ms after a change between SILK and CELT without a bridge are made up, and in about a third of the cases they differ from what libopus 1.6.1 makes up. Find out which sounds better. Tested with random packets only.

## Everything
- TLS for outgoing connections.
- An audit of the cryptography.
- AWS-LC for the apps. An `evloop.App` can't call C code, so `apps/parrot` and `apps/studio` would have to keep the datagrams of DTLS and give them to `Peer.receive_with` between two turns of the loop.
- AWS-LC on Windows and Linux. `tools/awslc.sh` expects `libcrypto.a`, which MSVC calls `crypto.lib`, and `optional/awslc` names no system libraries.
- The rest of the cryptography on AWS-LC: X25519, AES-GCM, AES-CM, SHA-256 and HMAC. So far `optional/awslc` has P-256 only, and browsers choose X25519 for the key exchange.
- The end-to-end test in which Chrome answers our offers gives Chrome two seconds to start ICE again, and can fail on a computer whose processors are all busy. A longer call would do.
- The hash of a contestant in the benchmarks covers only the files that its command names. Two builds of TEN with different extensions have the same one.
- Measurements beyond one core.
