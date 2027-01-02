# Design

Six parts of a voice AI agent, written in Blood, and the apps that join them.

## Principles

1. **No dependencies.** We use only Blood's standard library (`std`). Only the tests use Blood's own `verify`, and only programs that ask for `optional/awslc` link AWS-LC.
2. **Sans-I/O.** Everything but `evloop` has `caps: []`: no network, no clock, no randomness. You pass in the bytes that arrived and the time, and get back the bytes to send and what happened.
3. **The libraries don't know each other.** Only standard types such as `[u8]`, `[f32]`, `str` and `u64` cross a border. Joining them is the job of `apps/`.
4. **Everything that grows has a limit.** Every buffer, queue and list that a peer can fill.
5. **Bytes from outside never stop the program.** Bad input becomes an error value.
6. **Every reply has a number.** Numbers are never used again. Audio of a cancelled reply that arrives late is not played.
7. **The history keeps only what the other side heard.**
8. **A conversation flow is data.** A flow drawn on the page and a flow written in code have the same form.

`sh tools/check.sh --rules` checks 1 to 3.

## What the model checks cover

`blood test` on `lib/voice`, `lib/studio`, `lib/rtc` and `apps/studio` uses Blood's `verify` to explore every reachable state of the finite models below. For each transition, `conform` resets the implementation, takes one shortest path to the starting state, then compares the observed state and output after the transition. Both checks require `Proved`. Different histories can lead to the same model state, so this covers only one such history per transition. The randomized tests still exercise longer conversations and a wider range of inputs.

- [Agent](../lib/voice/agent_verify_tests.blood) starts up to two replies of at most one sentence each. It checks interruptions, late reports, audio acceptance and whether each reply ends exactly once. Eventual completion assumes that time continues to advance and the caller supplies ticks.
- [Runner](../lib/studio/runner_verify_tests.blood) uses a model node with two exits and a limit of two turns. It checks when a choice and its value take effect, including interruptions, late completion and choosing again. A [separate test](../lib/studio/runner_limit_tests.blood) sends silence at each of the 20 positions in a cycle of failing model and call nodes and checks when the runner stops.
- [Ice](../lib/rtc/ice_verify_tests.blood) follows two addresses in ICE-lite mode. It checks selection, replies and consent as checks, nominations, requests with the wrong password, media and address loss alternate with 10-second ticks.
- [Peer](../lib/rtc/peer_verify_tests.blood) models one browser's STUN request, three DTLS flights, one audio packet and a timeout at 30 seconds. Separate traces follow an early packet through a complete handshake and repeated audio. It checks that the call connects once before delivering audio, delivers that packet at most once and stays silent after closing.
- [Inbox](../lib/rtc/sctp_verify_tests.blood) receives three ordered SCTP messages on one stream in all 24 first-arrival orders of four chunks. The middle message spans two chunks and the chunk numbers wrap through zero. It checks delivery order, duplicates and the cumulative and gap acknowledgements after each arrival.
- [Session](../apps/studio/session_verify_tests.blood) joins the agent, the runner and the services in a voice session. The flow listens, asks the model, makes two calls in a row and says goodbye, while the caller may start and stop speaking at any time, with up to two transcriptions under way. It checks that each answer, failure and end of a reply reaches only the node that waits for it, that nothing is fetched for a node the flow has left, except an answer of the model until the next reply, and that nothing goes on after the end. Time does not pass, so timeouts are left to the other tests.

`lib/evloop` can't use `conform`, because a trait can't reach a simulated network. Its two models are replayed in the same way by [a function of its own](../lib/evloop/wires_tests.blood), which runs the real loop on the network and clock of `std.sim`. The loop finishes its work between two actions. [Separate tests](../lib/evloop/asleep_tests.blood) check that it sleeps when there is nothing to do and wakes by itself.

- [One connection](../lib/evloop/life_verify_tests.blood): the app and the peer send, end, close and cut in any order, while the network takes one byte at a time and time passes in steps of two seconds. It checks that `closed` comes once and nothing after it, that the place and the socket are free then, and that after a close our end comes only when all is sent. The exceptions are a connection that is cut or aborted, one with too much queued, and one that can't send for 5 seconds. Its peer may see a normal end although bytes are missing.
- [Two places](../lib/evloop/places_verify_tests.blood): peers knock, the app dials and closes, and the OS runs out of files. It checks that a free place goes to whoever waits, that the connection that has lingered longest gives its place up, and that the app hears of the old one first.

## Overview

```
           apps/parrot  apps/studio      ← only these join the parts
   ┌────────┬──────┬───────┬───────┬────────┐
 evloop    web    rtc    sound   voice   studio
 (OS)     (pure)  (pure)  (pure)  (pure)   (pure)
```

Every library has the same form.

```
receive(now, input, mut out, mut events)   pass in input; what to send goes to out, what happened to events
deadline() -> Option<u64>                  when it wants to be woken next
tick(now, mut out, mut events)             that time has come
```

## evloop: the runtime

Waits for sockets and timers on one thread. It is the only part that touches the OS. An app implements the `App` trait and puts its requests into `Io`. `Io` is plain data, so an app can be tested without sockets too.

```blood
pub trait App {
    fn accepted(mut a: Self, conn: u64, listener: u64, mut io: Io)  // a connection we accepted, and at which of our addresses
    fn connected(mut a: Self, conn: u64, mut io: Io)             // io.connect has connected
    fn received(mut a: Self, conn: u64, bytes: [u8], mut io: Io)
    fn closed(mut a: Self, conn: u64, mut io: Io)                // exactly once, whoever closed it
    fn bound(mut a: Self, socket: u64, port: u16, mut io: Io)    // io.open_udp has its socket
    fn datagram(mut a: Self, socket: u64, from: std.sys.SocketAddr, bytes: [u8], mut io: Io)
    fn deadline(a: Self) -> Option<u64>
    fn tick(mut a: Self, mut io: Io)
}
io.now  io.send(conn, bytes)  io.close(conn)  io.abort(conn)  io.connect(addr) -> u64
io.open_udp(addr) -> u64  io.send_to(socket, addr, bytes)  io.stop()
evloop.run<A: App>(mut app, config) fails { std.sys.IoError }
Loop.open(config)  loop.ports()  loop.udp_port()  loop.run(mut app)  loop.turn(mut app) -> bool   // waits once; false means it is over
```

- An `App` can't touch the OS (a Blood trait can't have side effects). For work such as reading and writing files, the app stores a request as data, and `main` does it between calls of `loop.turn` and hands back the result. If the app answers `deadline` with a time that has passed, `tick` is called right away in the next turn.
- A connection's number contains a generation and is never used again. A `send` to a closed connection is ignored.
- UDP sockets come and go while the loop runs: `open_udp` asks for one, and `bound` tells its port before its first datagram, or `closed` comes. They share the numbers and `max_conns` with connections. `send` on one is ignored, and `close` and `abort` both close it at once, since what was sent has gone. The socket of `Config.udp` has the number 0 and takes no place.
- `close` sends what is left, tells the peer that our side has ended, reads and discards for up to 2 seconds until the peer ends too, and then closes. Closing with unread data would cut the connection before the last answer reaches the peer. `abort` closes at once.
- A connection with too much unsent data is cut off. We don't keep using memory for a slow peer.
- Each wait reads a limited amount from each connection (`Config.read_share`) and each UDP socket, and lets in at most 64 new connections per listener, so that a busy one doesn't make the others wait. A datagram of more than 2048 bytes is lost.
- On Windows a wait costs more with each socket, about 0.5 µs, whether anything arrived or not. So with 32 sockets or more, while datagrams trickle in, the loop waits at most 2000 times a second and reads what has come together. A datagram may then lie there for half a millisecond or a little more.
- To use several cores, run one loop per thread. A conversation stays within one loop, so no locks are needed.

## web: HTTP and WebSocket

An HTTP/1.1 server and client, Server-Sent Events, and both ends of WebSocket. There is no TLS. To serve the public, put a proxy that terminates TLS in front.

```blood
RequestReader.new(max_head, max_body)  .receive(bytes) -> Option<Request> fails { BadRequest }
Request                                .method .target .body  .header(name) .headers() .lists(name, token)
respond(mut out, status, headers, body) fails { BadHeader }
write_request(mut out, method, host, target, headers, body) fails { BadHeader }
ResponseReader.new(max_head)  .receive(bytes, mut events)  .finish(mut events)  // Head / Body (a piece) / End
SseReader.new(max_event)      .receive(bytes, mut events)                       // { event, data }
accept_ws(request, max_message, mut out) -> Ws fails { BadRequest }
WsConnect.new(nonce, seed, max_message)  .write_request(..)  .accept(head) -> Ws   // the client side; the caller passes in the randomness
```

- A `Request` keeps its field lines as they arrived and notes where each name and value is. A string is made only when somebody asks for one. `Request.new` builds one by hand, for tests of code that answers requests.
- We refuse requests that two servers could read differently: folded headers, a space before the colon, a bare line feed, a missing or repeated `Host`, and `Content-Length` together with `Transfer-Encoding`.
- `write_request` writes `Host` and `Content-Length` itself and refuses headers of those names from the caller. Headers written in a flow's `call` can't change where a request ends.

## rtc: WebRTC

Calls with browsers and with SFUs: audio tracks and data channels over one connection. Either side may make the offer, the first one and any later one. We answer as ICE-lite when our address is a public one of IPv4 and the other side starts DTLS. Otherwise we make ICE checks ourselves, because a home router may let nobody in before we have sent something.

```blood
Identity.new(entropy: [u8; 32], now_unix: u64) -> Identity       // a P-256 key and a self-signed certificate; one per process is enough
Reach { udp: Addr, tcp, mapped, relay }                           // where the other side can reach us; only `udp` has to be there
Peer.new(identity, reach, entropy: [u8; 64]) -> Peer

peer.answer(now, offer: str) -> str fails { BadSdp }              // the first offer of the other side, or a later one
peer.add_audio(direction) -> u64 fails { TooMany }                // what we want ourselves; `needs_offer` is true until it is agreed on
peer.open_channel(label) fails { TooMany }                        // reliable and in order; the label has at most 256 bytes
peer.restart(now, reach)                                          // we can be reached elsewhere now (ICE restart)
peer.needs_offer() -> bool   peer.offer() -> str   peer.accept(now, answer: str) fails { BadSdp }
peer.add_candidate(now, candidate: str)                           // one that came apart from the SDP
peer.forget(now, addr)                                            // the TCP connection to `addr` is gone

peer.claims(from: Addr, datagram) -> bool                         // to share one UDP port among many peers
peer.receive(now, identity, from: Addr, datagram, mut out: Vec<Transmit>, mut events: Vec<PeerEvent>)
peer.tracks() -> Vec<AgreedTrack>   peer.sending(track) -> Option<Codec>    // Opus / G722 / Pcmu / Pcma
peer.send(now, track, payload: [u8], mut out)                     // 20 ms of encoded audio
peer.send_message(now, channel, message, mut out) fails { ChannelError }    // Text or Binary
peer.close_channel(now, channel, mut out)
peer.deadline()  peer.tick(now, mut out, mut events)  peer.close(now, mut out)

PeerEvent: Connected / Audio { track, codec, payload } / Lost { track }
         / ChannelOpen { channel, label } / ChannelRefused { label } / Message { channel, message }
         / ChannelClosed { channel } / Closed { why }

Turn.new(login, stream, family, entropy, now)                     // our place on a TURN server, for all calls together
turn.send(now, to, data, mut out)  turn.receive(now, packet, mut out) -> TurnEvent  turn.deadline()  turn.tick(now, mut out)
turn.relayed() -> Option<Addr>   turn.mapped() -> Option<Addr>    // the address it lends us, and ours as it sees it
Deframer.new(kind)  .push(bytes, mut packets)   frame(packet, mut out)    // datagrams in a TCP stream

TurnServer.new(config, secret: [u8; 32], now, unix_now)           // our own TURN server, without its sockets
TurnServerConfig { realm, logins, peers, own, has_v6, max_allocations, max_per_user }   // logins: Accounts or coturn's shared secret
server.receive(now, from: Addr, packet, mut out: Vec<TurnStep>)   // from a client: a datagram, or a packet of its TCP stream
server.from_peer(now, relay, from: Addr, bytes, mut out)          // a datagram on the socket of `relay`
server.opened(now, relay, at: Addr, mut out)   server.refused(now, relay, mut out)
server.gone(from, mut out)   server.deadline()   server.tick(now, mut out)

TurnStep: ToClient { to, bytes } / ToPeer { relay, to, bytes } / Open { relay, is_v6 } / Close { relay }
```

- `Session` holds what this side wants, what both sides agreed on and an offer of ours without its answer. It gives out an `Agreement`, and `Peer` makes the call match it. So a first offer and a later one take the same way, and a failed one changes nothing.
- A section keeps its place in the SDP for the whole call. A track that the other side refuses is not asked for again. If both sides offer at once, answering the other's offer drops ours, and `needs_offer` stays true until the next one.
- An `Addr` says how a datagram goes: over UDP, over a TCP connection or through our TURN server. ICE tries direct UDP first. TCP and the TURN servers of both sides come a second later. The app moves the bytes (`apps/lines`).
- The order matters. We speak DTLS only with a peer that has sent STUN with a valid signature, and take audio only from a peer that has finished DTLS. A STUN signature alone doesn't stop a forged source address, so DTLS starts with a `HelloVerifyRequest` that proves the round trip. Anyone can send what arrives before that proof, so it changes no state and gets no refusal. We never send an unproven peer more than we received from it.
- When we answer as ICE-lite, the browser chooses the address. We send to the one that its last valid STUN with `USE-CANDIDATE` came from. The conversation goes on when a phone moves from Wi-Fi to the mobile network. An ICE-lite agent makes no checks, so a caller that can forge its source address can point the audio of its own call at somebody else.
- When we choose, we check up to 32 candidates and nominate the first that answers, twice a second until the peer sends more than STUN. After that we ask for consent every 4 to 6 seconds (RFC 7675).
- When we answer without ICE-lite, the peer nominates. Until one of our checks has been answered at an address, only checks, answers to checks and a `HelloVerifyRequest` go there, and once its cookie has come back, the DTLS handshake.
- A peer that nominates may name several addresses and use only one, as Firefox does. When it leaves the one in use alone for 10 seconds, we go to another one that it checks, even to a new one that a NAT has given it. Audio counts as use too. As ICE-lite we go only to an address that the peer has nominated, and audio doesn't count.
- An address that is nominated and then falls silent for 3 seconds before the peer uses it gives way to the next one.
- A restart has a login of its own. The old address stays in use until the new login has one.
- When the first section goes, the others lose the transport they shared, and browsers start ICE and DTLS again. We wait for the new DTLS handshake and use the old keys until it is done, because other peers keep their transport. If nothing ever comes for the new handshake, the old keys stay. Data channels end with the old transport.
- We close when no valid STUN comes for 30 seconds, or no answer to ours when we choose, or when the peer takes its consent back with a 403. We give up when no connection is made within 30 seconds.
- The first audio that `send` sends after a pause carries the marker, and its timestamp moves on by the time that passed.
- A packet belongs to the track that its header extension names (RFC 9143), else to the one that knows its source, else to the only one that takes its payload type.
- Data channels run on our own SCTP over DTLS. It has one path, no heartbeats and no restart, since ICE and DTLS know better whether the peer is there. A message has at most 256 KiB and 1 MiB may wait to be sent.
- An acknowledgement travels with the next data if there is any, and packets that arrive together get one. Our SCTP packets have at most 1188 bytes, so that a datagram stays within 1280 with DTLS, TURN and IPv6 around it. A message may come in any number of pieces, but at most 2048 may wait behind a missing one.
- `small.blood` has a few functions that `std` has too. Those of `std` do more and made a program with a call in it 26 KB larger.
- Inside: STUN (RFC 8489), ICE (RFC 8445, and RFC 6544 for TCP), TURN (RFC 8656), SDP (RFC 8866, 8829), both sides of DTLS 1.2 (RFC 6347, with use_srtp from RFC 5764), SRTP (RFC 3711 and 7714), RTP and RTCP (RFC 3550), SCTP (RFC 9260, 3758 and 6525), data channels (RFC 8831 and 8832), and a reordering buffer.
- For cryptography we use `std.crypto` (AES-GCM, SHA, HMAC, X25519) and write only what it lacks, P-256 and AES-CM. Our AES-CM encrypts two blocks at a time with byte shuffles (Hamburg's vector permute method, tables from `tools/aes_tables.mjs`), because `std` lets nothing else use the processor's AES instructions. Calculations that touch secrets take constant time.
- A program may replace our P-256. `rtc.P256` is a service with four operations on plain bytes, and `receive_with` and `new_with` use the one that the caller provides. `receive` and `new` always use ours. `optional/awslc` has one on AWS-LC, which a program adds with `Dep { name: "awslc", allow_ffi: true }`:

  ```
  provide { awslc.P256 } {
      let identity = rtc.Identity.new_with(entropy, now_unix)
      peer.receive_with(now, identity, from, datagram, mut out, mut events)
  }
  ```

  Blood shows in the type of a function that it may call C, and a trait method can't. So an `evloop.App` can't call `receive_with`, only the program between two turns of the loop. `tools/e2e/awslc_check` compares both implementations and connects them with each other.
- SRTP uses `AEAD_AES_128_GCM`, which runs on the processor's AES instructions, or `SRTP_AES128_CM_HMAC_SHA1_80`. As DTLS client we offer both, GCM first, and the server picks. As server we take GCM whenever the client offers it. Chrome as DTLS server picks the old one of the two.
- We check the peer's certificate against the fingerprint in the SDP and don't connect if they differ.
- `FakeBrowser` plays the browser's side, to try a call without a network. Only tests use it.
- Not included: video, simulcast, asking again for lost packets, DTLS 1.3.
- [webrtc-interop.md](webrtc-interop.md) lists the browsers, libraries and SFUs it has been tried with, and what is missing for more of them.

The package also has a TURN server (`TurnServer`, RFC 8656), which calls don't use. `apps/turn` makes a program of it.

- It gives out what to do as `TurnStep`s: what to send to whom, and which UDP socket of a relay to open and close. The app listens on one socket per transport and address family, because a client is known by its address and transport alone. A relay number carries a generation, so that a late word about a closed one is ignored.
- A login is a long-term credential with MESSAGE-INTEGRITY. The nonce is the time and an HMAC over it and the client's address, so the server keeps none. A request without a good login gets the same 401 for a name that exists and one that doesn't, without SOFTWARE, so that little comes back to a forged address. What is neither STUN nor ChannelData of a client is dropped.
- By default a peer has to be on the public internet (`TurnPeers.Public`): no loopback, private, link-local, multicast or other special address, so cloud metadata services stay out of reach. IPv6 peers have to be global unicast or NAT64 to a public IPv4 address. Teredo, 6to4 and port 0 are refused with any setting, and a relay of ours gets no allocation of its own (RFC 8656, sections 21.1.7 and 21.4). At the server's own addresses (`own`) only the ports of other relays can be reached.
- Allocations, allocations per user, permissions and channels per allocation (256 each, which is what `Turn` may use) and the length of a request are limited. A lifetime is 10 to 60 minutes, a permission lasts 5 and a channel 10.
- ChannelData takes one look-up of the client, then the channel, and one buffer for what goes out. On a desktop PC that is about 40 ns with one allocation and 100 ns with 5000, at 120 bytes, without the sockets. A Send or Data indication takes about 80 ns, and up to 150 ns with 5000. The FINGERPRINT of a Send indication is not checked, because that would cost 9 ns a byte.
- An allocation with one peer takes about 460 bytes of memory.
- Not included: TLS and DTLS, TCP relays (RFC 6062), EVEN-PORT and reserved ports (508), DONT-FRAGMENT, both address families in one allocation, MESSAGE-INTEGRITY-SHA256, reports of ICMP errors.

## sound: audio processing

```blood
decode_pcm16 / encode_pcm16        // between 16-bit integers and [f32]
ulaw / alaw / G722Encoder / G722Decoder
OpusDecoder.new(channels, rate_hz)  .decode(packet, mut out) fails { BadOpus }  .lost(mut out)   // 48000 or 16000
OpusEncoder.new(bytes)     .encode(samples, mut out)                     // 20 ms of 16 kHz mono into packets of that size, or of 3 bytes for silence
Resampler.new(from_hz, to_hz)      // a windowed sinc without breaks between calls
Gate                               // finds the start and end of speech from the energy
write_wav / read_wav
```

- A sample is an `f32` from -1 to 1. There is one channel, except where Opus has two.
- `OpusDecoder` reads all of Opus (RFC 6716, RFC 8251): SILK, CELT and both together. It passes the official test vectors. `OpusEncoder` writes only what we need, CELT with 20 ms of one channel and a constant size, except that silence takes 3 bytes. `apps/call` sends 32 kbit/s.
- `Gate` takes the quietest recent time as the noise floor and calls it speech when the sound is 10 dB above that. For the first 4 seconds it assumes a room at -40 dBFS, so it hears someone who speaks right after connecting. It uses no trained model.

## voice: the conversation engine

`Agent` decides whose turn it is and keeps speech recognition, the language model and speech synthesis in order. It knows no service by name. It doesn't decide what to answer either. When it knows what the other side said, it reports `UserSaid`, and the app chooses `say` or `ask`.

Every job is named by the number of its reply (`reply`). An utterance and the reply to it have the same number. If another reply has started in between, the reply gets a new number. Numbers only go up.

```blood
Agent.new(config)
agent.handle(now, input: Input, mut out: Vec<Action>)
agent.audio(now, reply, part, samples: u64) -> bool               // play it only when this is true
agent.say(now, text, barge_in: bool, mut out)                     // speaks a fixed text; also used to speak first
agent.ask(now, prompt: Prompt, mut out)                           // lets the language model answer; Prompt { instructions, tools }
agent.pass(now)                                                   // answers nothing and waits for the next utterance
agent.expect(now, silence_ns: u64)                                // gives Silence once when nobody has spoken for this long; a cough or other noise doesn't cancel it
agent.stop_expecting()                                            // stops that
agent.deadline() -> Option<u64>

Input:
  SpeechStarted / SpeechStopped                 from speech detection
  Transcript { reply, text }                    from speech recognition; empty means it was noise
  Delta { reply, text }                         a piece of the language model's output
  ToolCall { reply, name, arguments }           the language model called a tool
  ModelDone { reply }
  ToolResult { id, content, go_on: bool }       if go_on is false for all, the model is not asked again
  PartDone { reply, part }                      all audio of one sentence has been passed in
  Played { reply, samples }                     how much the other side's device has played
  Failed { reply }                              one of the jobs failed
  Tick
Action:
  Transcribe { reply }                          turn the last utterance into text
  UserSaid { reply, text }                      we know what the other side said; answer with say or ask
  Ask { reply, messages, tools }
  CallTool { reply, id, name, arguments }       Agent gives the id, because a server's own numbers can repeat
  Speak { reply, part, text }                   turn one sentence into audio; only one at a time
  Cancel { reply }                              stop the jobs of this number: for a reply the language model and the synthesis, for an utterance a recognition that has not ended after 10 seconds
  Flush { reply }                               discard the audio that waits on the other side's device
  Finished { reply, heard, complete }           the reply is over; heard is the text that was really heard
  GaveUp { reply, why }                         out of time, or failed
  Silence                                       nobody spoke for the time set with expect
```

- Speech that starts and ends during a reply with `barge_in` set to `false` is discarded. All other speech becomes text, even when it ends in the middle of a reply.
- We don't send audio ahead to the other side's device. `Player` gives it out in real time. Only about 0.1 seconds wait on the other side, so an interruption takes effect at once, and we know here how much was heard. This works the same over WebSocket and WebRTC.
- We ask for the synthesis of the next sentence once less than 20 seconds of audio are still unheard. Audio doesn't pile up in a long reply, and an interruption wastes less synthesis.
- Every `say` and `ask` ends with exactly one `Finished` or `GaveUp`. When the model only calls a tool and says nothing, that is a `Finished` with an empty `heard`.
- When the other side pauses to think and goes on before the reply is heard, the earlier words and the rest count as one utterance. We don't stop the earlier recognition, and report `UserSaid` when all results are in.
- When a reply is interrupted, we estimate how much of it was heard as a share of its characters, and keep only that part of the text in the history. The full length of a sentence still in synthesis is unknown, so we estimate it from the speed of the sentences before it.
- An interruption while we wait for a tool's result doesn't stop the tool. The result goes into the history later. The model must not be left unaware of, say, a booking that has already been made.
- One reply may go through at most 8 rounds of tool calls. The history has a limit on entries and on characters and drops the oldest first. Tool calls and their results are always dropped together.

```blood
Player                             // stores a reply's audio and gives it out in real time, 20 ms at a time
  player.push(now, reply, samples: [f32])   player.next(now, mut frame: Vec<f32>) -> Option<u64>   // the number of the reply it gave out
  player.flush(reply)                    // ends the reply: discards the rest and accepts the next reply
  player.played(now) -> Option<Played { reply, samples }>   player.deadline()
Sentences                          // cuts the language model's output into sentences for synthesis, in Japanese and English
History                            // the list of messages; the other side's messages in a row become one
chat_request(model, messages, tools) -> str        // bodies of OpenAI-compatible requests and responses; it knows no HTTP
ChatReader  .receive(data: str, mut out)           // one line of the stream at a time
speech_request(SpeechModel, text, AudioFormat)  transcription_request(..)  transcription_response(body)
```

## studio: the visual builder

```blood
Language: En / Ja
in_language(language, en: str, ja: str) -> str     // picks the wording for the language
Flow.parse(json: str, language: Language) -> Flow fails { BadFlow }    flow.to_json() -> str
flow.problems(language: Language) -> Vec<Problem>  // Problem { node, field, port, text, severity: Error / Warning }
Runner.new(flow, inputs: Map<str, str>, language: Language) -> Runner fails { NotRunnable }     // refuses a flow with even one Error
runner.start(mut out: Vec<Step>)
runner.handle(input: RunInput, mut out: Vec<Step>)
runner.node() -> str    runner.variables()
exits_schema(exits) -> str                         // the arguments of the tool that chooses an exit, as a JSON Schema
editor_html() -> str                               // one HTML page that loads nothing from outside; its language follows navigator.language

RunInput: Said{complete} / UserSaid{text} / Silence / Exit{port, values} / CallDone{status, body} / Failed
Step:     Say{text, barge_in} / Listen{silence_ms} / Converse{instructions, exits, silence_ms} / Refuse{why} /
          Call{method, url, headers, body, timeout_ms} / End / Broken{why}
```

`Flow.parse`, `flow.problems` and `Runner` write their reasons and refusals in the language they are given. The editor page picks Japanese when `navigator.language` has the primary subtag `ja` and English otherwise, and sets `<html lang>` to match.

- `Runner` always waits for one thing. What the other side says while it isn't listening is kept as one text (up to 8000 characters) and passed to the next `listen` or `model`, because some people answer in the middle of a question.
- When the model chooses an exit, we don't go on until the sentence being spoken is over (`Said`). If it is interrupted, we take back the exit and go on with the conversation. Most of the time the other side is correcting something.
- When the model chooses an unknown exit or leaves out a variable that is needed, we return `Refuse`. The app tells the model so as the tool's result.
- `Failed` can come at any stage. For `say` it leads to `Broken`, for `model` and `call` to the exit `failed`.

The JSON of a flow has this fixed form.

```json
{
  "version": 1,
  "name": "Take a booking",
  "inputs": [ { "name": "today", "example": "December 28" } ],
  "start": "hello",
  "nodes": [
    { "id": "hello", "type": "say", "title": "Greeting", "x": 80, "y": 80, "text": "Thank you for calling.", "barge_in": true },
    { "id": "ask", "type": "listen", "title": "Request", "x": 360, "y": 80, "variable": "wish", "silence_ms": 8000 },
    { "id": "sort", "type": "branch", "title": "Sort", "x": 640, "y": 80,
      "cases": [ { "port": "c1", "label": "Booking", "variable": "wish", "test": "contains", "values": ["book", "booking", "reserve"] },
                 { "port": "c2", "label": "Third time", "variable": "", "test": "visits", "values": ["3"] } ] },
    { "id": "talk", "type": "model", "title": "Ask for the details", "x": 920, "y": 80,
      "instructions": "Ask for the date and the number of people. Today is {{today}}.", "silence_ms": 10000, "max_turns": 20,
      "exits": [ { "port": "e1", "label": "Got them", "description": "The date and the number of people are known",
                   "variables": [ { "name": "date", "description": "Date of the booking, for example 2026-12-28" } ] } ] },
    { "id": "save", "type": "call", "title": "Save", "x": 1200, "y": 80,
      "method": "POST", "url": "http://localhost:9000/book", "headers": [ { "name": "Content-Type", "value": "application/json" } ],
      "body": "{\"date\":\"{{date}}\"}", "timeout_ms": 10000, "save": [ { "variable": "number", "path": "booking.id" } ] },
    { "id": "bye", "type": "end", "title": "End", "x": 1480, "y": 80, "text": "Your booking is made." }
  ],
  "edges": [ { "from": "hello", "port": "next", "to": "ask" } ]
}
```

| Type | What it does | Exits |
| --- | --- | --- |
| `say` | Speaks a fixed text. With `barge_in` set to `false` it can't be interrupted | `next` |
| `listen` | Waits for the other side to speak and stores it in a variable | `next`, `silence` |
| `model` | Gives the language model instructions and lets it hold the conversation. The model chooses the exit | one per `port` in `exits`, `silence`, `failed` |
| `branch` | Goes to the first case from the top that matches | one per `port` in `cases`, `else` |
| `call` | Calls an HTTP API and stores the values at each `path` of the JSON response in variables. An empty `path` means the whole body, and `null` counts as not found | `ok` (a 2xx status, and every value was found), `failed` (also when the finished URL or body is over 64 KiB) |
| `end` | Speaks `text` if there is one and ends the conversation | none |

- `inputs` are values passed in from outside the conversation. A trial run on the page uses `example`.
- `port` is a name the machine gives, and it never changes. `label` is the name a person gives.
- `test` is one of `equals` and `contains` (one match among `values` is enough), `exists`, `less` and `greater` (compared with the first number in `values`), and `visits` (this node has been reached at least as often as the first number in `values`). To compare text, we drop spaces and punctuation at both ends and ignore the difference between full and half width, between upper and lower case and between `’` and `'`. To compare numbers (`less`, `greater`, `visits`, and `equals` when both sides are finite numbers), we only even out the width and drop spaces at both ends, and keep signs and decimal points. A value that ends up empty (such as `。`) doesn't match, but an explicit `""` in `equals` matches an empty variable. In `contains`, a wanted value that starts with a Latin letter or digit matches only when the character before it is not a Latin letter or digit, and the same holds at its end. Latin letters are `a-z` after folding and the letters in U+00C0 to U+024F; other scripts match anywhere.
- `{{variable}}` is replaced once in the texts of `say`, `end`, `model` and `call` (but not in the `method` of a `call`). A `{{` inside a value is not replaced again. In the `url` of a `call` we encode the value for a URL, and in a JSON `body` for a string, so the other side's words can't rewrite the destination or the fields. Above `MAX_REQUEST_BYTES` (64 KiB), `render_url` and `render_json` return `.None` instead of cutting the text off, and the `call` goes to the exit `failed`.
- Until the other side speaks or stays silent, a flow may enter `model` and `call` nodes at most 20 times in total. Beyond that, `Broken` stops the conversation. This keeps a flow from running forever when a request that fails at once leads back to itself.
- Only `version` `1` opens (and `1` is assumed when it is missing). We don't open a file with `0`, `null`, or 2 and above, so that saving it can't drop fields we don't know.
- An `Error` in `problems`: no start; an exit that leads nowhere (only a warning for `silence` and `failed`); an edge from a node or exit that doesn't exist; two edges from the same exit; a repeated ID or `port`; a circle without a `listen`, `model` or `call`; an empty required field; a variable that is set nowhere; an unclosed `{{`; a greater or less comparison with something that is not a number (including `nan` and `inf`); a `method` other than `GET`, `POST`, `PUT`, `PATCH` and `DELETE`; a URL that doesn't start with `http://` or `https://`; a control character in a URL; a `{{` in the host part of a URL; a header with a line break or control character; a `body` that can't be read as JSON; a `path` in `save` with an empty part (`a..b`, `.a`, `a.`); and anything over a limit (500 nodes, 2000 edges, 100 each of `values`, `cases`, `exits`, `variables`, `headers` and `save` in a node, 8000 characters in one text).
- A `Warning` in `problems`: a node that can't be reached, and a node from which no path leads to an `end`.

## The apps

- **`apps/parrot`**: a parrot that answers with your voice when you speak and that you can interrupt. It needs no API key. You can talk to it over both WebSocket and WebRTC.
- **`apps/studio`**: draw a flow on the page, save it, and try it right there by talking. For the language model and the rest it connects to OpenAI-compatible HTTP servers (such as Ollama or a local Whisper). Without them you can still try a flow that has no `model`, by text.
- **`apps/call`**: the wiring of one call, which the two apps share. It only joins the libraries and holds no sockets (`caps: []`).
- **`apps/lines`**: how the datagrams of calls get in and out, which the apps and the call tools share: one UDP port, up to 128 TCP connections and a TURN server. When all are taken, the oldest that no call uses gives up its place. A call has at most 8. It joins `evloop` and `rtc`.
- **`apps/turn`**: a TURN server for others to use, over UDP and TCP at one IPv4 address, with a UDP socket of its own for each relay. The port of a relay is random, so that nobody can guess it. A TCP connection that has no allocation is closed after 30 to 40 seconds or 4 KB, and the oldest of them makes room when all 1024 places are taken. It joins `evloop` and `rtc`, and takes the stand-in addresses of TCP clients from `lines`.

```blood
Talk                               // one conversation: finds speech, records it, and gives out the reply's audio on time; always 16 kHz
  talk.hear(now, samples: [f32], mut out: Vec<voice.Action>)
  talk.is_hearing() -> bool                                           // the caller is speaking right now
  talk.take_recording(reply) -> Vec<f32>                              // hands over the speech that Transcribe asks for, with 0.3 seconds before it
  talk.speak(now, reply, part, rate_hz, samples: [f32]) -> bool       // synthesized audio; true if it was taken; converts to 16 kHz inside
  talk.say / ask / pass / expect / handle                             // as in Agent; a Flush reaches the Player here too
  talk.stop_sound(now, mut out)                                       // goes on without audio: discards speech in progress, stops counting silence, and treats audio that waits to be played as heard
  talk.deadline()  talk.tick(now, mut frames: Vec<Vec<f32>>, mut out)  // frames holds the audio to send, 20 ms (320 samples) each
SocketLine                         // audio over WebSocket
  line.receive(bytes, mut out: Bytes, mut heard: Vec<f32>, mut texts: Vec<str>) -> bool    // false if it closed
  line.send(frame, mut out)   line.flush(mut out)   line.text(json, mut out)   line.close(mut out)
RtcDesk                            // all WebRTC calls, each with one audio track: sorts what arrives into calls, and encodes and decodes
  desk.answer(now, offer, reach, entropy) -> { call: u64, sdp: str } fails { rtc.BadSdp }
  desk.replace(now, old, offer, reach, entropy, mut out)              // reconnects: ends old if the offer is valid; works even when full
  desk.receive(now, from, datagram, mut out: Vec<rtc.Transmit>, mut events: Vec<DeskEvent>)   // Connected / Heard / Closed, each with its call
  desk.send(now, call, frame, mut out)   desk.close(now, call, mut out)   desk.deadline()   desk.tick(now, mut out, mut events)
Lines                              // tell it what the loop tells you, hand what has arrived to the calls and give it what they send
  Lines.new(udp, tcp, relay, seed)   lines.reach() -> rtc.Reach       // `relay` is in it once the TURN server has given us an address
  lines.accepted / received / closed / datagram / tick / deadline     // as in evloop's App
  lines.send(out: [rtc.Transmit], mut io)   lines.claimed(from, call, now)  // keeps the connection of a call open
  lines.released(call)               // the call is over, and its connections make room for others
```

The WebRTC answer names this computer's address on the LAN. Once a page may use the microphone, neither Chrome nor Edge tries a candidate at `127.0.0.1` any more (we measured this). UDP listens on the LAN address too. Without a LAN we use `127.0.0.1`. HTTP listens only on `127.0.0.1`.

In `apps/studio`, `Session` carries out a trial run. It joins the flow (`Runner`), the conversation (`Talk`) and the outside services, and holds no sockets. Text and voice take the same path. Typed text counts as speech, and without voice a reply counts as played after a short silence. When a call drops, or while it reconnects, the conversation goes on in text: sentences in synthesis or waiting to be played count as spoken, and speech still being recognized is discarded.

Audio over WebSocket is 16 kHz, 16-bit, one-channel PCM in both directions, 20 ms per binary message. Text messages are JSON. When `{"type":"flush"}` arrives, the page discards the audio it has stored. The session's language comes from the WebSocket upgrade request's `Accept-Language`; every message the session sends to the page, every tool description it writes for the language model and every refusal uses it. HTTP answers, including problem texts on save, use the request's `Accept-Language` the same way: Japanese when the first tag's primary subtag is `ja`, English otherwise or when the header is missing. Without `--language`, speech recognition is told the session's language (`ja` or `en`); the command-line help and errors are in English.

What `apps/studio` and its page agree on:

```
GET  /                       the page
GET  /api/flows              [ { "id": "booking", "name": "Take a booking" } ]
GET  /api/flows/ID           the flow's JSON
PUT  /api/flows/ID           saves it, even with problems. { "problems": [ { "node": "ask", "field": "variable", "port": "", "text": "...", "severity": "error" } ] }
POST /api/offer              takes a WebRTC offer (SDP) and returns the answer. The header X-Session holds the id from /api/talk
WS   /api/talk               a trial run
  page →   { "type": "start", "flow": {...}, "inputs": { "today": "..." }, "real_calls": false }
           { "type": "text", "text": "..." }  { "type": "silence" }  { "type": "stop" }
           { "type": "call_result", "status": 200, "body": "..." }          with real_calls false, a person fills in the response
  server → { "type": "session", "id": "..." }  { "type": "node", "id": "ask" }  { "type": "say", "text": "..." }
           { "type": "user", "text": "..." }   { "type": "listen" }  { "type": "variables", "values": { "wish": "..." } }
           { "type": "call", "method": "POST", "url": "...", "body": "..." }
           { "type": "end" }  { "type": "error", "text": "...", "node": "ask" }
```

## Known weak points

- The cryptography has not been audited, and neither has `std.crypto`. It needs an audit before use in public.
- There is no TLS for outgoing connections, so cloud APIs are reached through a local proxy.
- Blood is not at 1.0 yet, and a new version can mean rewriting. `workspace.blood` pins the version.
- `apps/turn` uses one core, has neither TLS nor IPv6, and tells a client over TCP a stand-in instead of its own address, because Blood can't ask Windows for it.
- The TURN server limits no bandwidth and no rate of requests. A forged source address gets a 401 of up to four times what was sent, more with a long realm.
- Without TLS, who listens to a TURN login can try passwords against it at leisure, so they have to be long and random. A shared secret makes such ones.
- The TURN server guards only the addresses in `TurnServerConfig.own`. `apps/turn` puts in the one it listens at and the public one. A client with a login can reach any other public address of the same computer. A relay of ours is only refused as a client when it comes from one of those addresses with the port that `opened` was told, which a NAT in between may change.
