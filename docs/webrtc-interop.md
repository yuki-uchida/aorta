# WebRTC with other software

`lib/rtc` against browsers, WebRTC libraries and SFUs, on 28 December 2026: what connected, what broke and what is still missing. Everything ran on one Windows computer. Each call carried a 440 Hz tone for a few seconds, and "works" means that the tone arrived with the right pitch and no lost packet.

## Clients

An empty field was not tried.

| Other side | It offers, we answer | It answers as DTLS client | It answers as DTLS server |
| --- | --- | --- | --- |
| Chrome 159.0.8154 | works | works | works |
| Firefox 148.0.2 | works | works | works |
| libwebrtc (`@roamhq/wrtc` 0.10.0) | works | works | works |
| aiortc 1.18.0 | works | works | works |
| werift 0.29.4 | works | works | works |
| libdatachannel (`node-datachannel` 0.33.7) | works | works | works |
| Pion 4.2.32 | works | | |
| str0m 0.26.0 | works | | |

The browsers, libwebrtc and aiortc choose Opus by themselves. The others were set up for G.722 or G.711.

A running call can change, too.

| Other side | Data channels | One more track | ICE restart |
| --- | --- | --- | --- |
| Chrome, whoever offers | works | works | works |
| Firefox, whoever offers | works | works | works |
| Pion | works | works | works |
| libwebrtc | works | | works |
| aiortc | works | works | |
| werift, libdatachannel | works | | |

- The libraries got messages of up to 65,536 bytes back unchanged, and the browsers up to 262,144. On this computer 10 MB went to our echo and back in 1.5 seconds with Firefox and in 5.6 with Chrome.
- Chrome also calls us over TCP when the page takes the UDP candidates out of our answer. LiveKit's offers work over TCP alone too.
- Our caller and our echo reach each other over UDP, over TCP alone, and through a TURN server made with Pion, to which we spoke over UDP and over TCP.
- Our own TURN server (`apps/turn`) carries calls between our caller and our echo, and between Chrome and our echo, with the client's side over UDP and over TCP and with every other way closed.
- When the first track is stopped, both browsers start ICE and DTLS again, also between themselves. The audio of the other tracks goes on and the data channels close. Chrome can open new ones. Firefox can't, not even to another Firefox.

Our own caller and our own echo work with each other too. Pion sent the echo 75,000 packets in 37 seconds, about 40 times the normal rate, and got all of them back. So both sides agree on what happens when the 16-bit sequence number starts again and SRTP's rollover counter goes up.

## SFUs

Here we make the offer, except for the last line.

| Server | We publish | We listen |
| --- | --- | --- |
| MediaMTX 1.23.0 (WHIP and WHEP) | works | works |
| mediasoup 3.40.0 (ICE-lite, either DTLS role, all four codecs) | works | works |
| LiveKit 1.14.1 (`/whip/v1`, and `/rtc/v1` with one connection) | works | works, see below |
| LiveKit 1.14.1 (two connections, LiveKit makes the listener's offers) | | works |

- **LiveKit with one connection.** LiveKit says `mediaSectionsRequirement` when it has a track for us that is not in its last answer. The app has to add as many tracks as that names and offer again, also when it names none. A listener that came before both speakers heard both of them this way. This matters even when the speaker is already there, because LiveKit may answer our first offer before it has added the speaker's track: a listener that ignored the message heard nothing in 6 of 14 calls, and one that offered again heard the speaker in 30 of 30.
- **LiveKit with two connections.** The first offer has data channels and no audio. Each speaker that comes brings another offer. We heard four that came and went during one call.
- **A browser on the other side of MediaMTX** works in both directions, with the Opus that it chooses by itself and with G.722 and PCMU.

Janus and other servers that need Linux were not tried.

## Bad networks

A relay between both sides lost, repeated, swapped or delayed datagrams.

- Every call from our caller to our echo connected: 15 each with 5% and with 20% loss each way, with every datagram repeated, with up to 40 ms of reordering and with 300 ms of round trip time.
- An undisturbed call connects in about 0.3 seconds, one with 5% loss in at most 1.8 seconds, one with 20% loss in 2 seconds and sometimes 7.
- With 20% loss, 2 of about 70 calls to MediaMTX failed. MediaMTX is the DTLS client there. It waits longer after each lost ClientHello and gives up the call after 10 seconds.
- Heavy loss ends a call in the long run. That happens when no request for consent is answered for 30 seconds, and RFC 7675 allows only one every 4 to 6 seconds. By calculation, a call lasts half an hour on average with 20% loss each way, and 11 hours with 10%.

## What broke

All of these are fixed.

- Firefox refused about half of our answers. The session id in the `o=` line used all 64 bits, and RFC 8829 allows 63.
- libdatachannel could never connect. It offers only the P-256 curve for the key exchange and we knew only X25519. RFC 8827 requires P-256.
- When the other side gave up a handshake, we waited the full 30 seconds. We ignored its alert because it came unencrypted.
- An answer to an ICE-lite offer said `a=ice-lite` too. Two lite sides wait for each other forever.
- With much loss the DTLS handshake ran out of time. We waited up to 4 seconds before we sent a lost message again. Now it is at most 1 second.
- The other bugs were in the new calling side, found before anybody used it:
  - After a nomination it was silent for 5 seconds, and Pion gives up its own checks after 1.5.
  - It refused LiveKit's handshake because of a mark that says "I could speak DTLS 1.3".
  - It forgot a request for consent when it sent the next one, so an answer that took longer than 5 seconds didn't count.
  - `apps/call` dropped the answers to our own checks, because they don't name the call they belong to. An ICE-lite server could not call our apps.
- Firefox nominates every address of ours that works and then asks for consent at only one of them, which need not be the last. When we took the last one's silence for the end, calls over two paths were cut after 30 seconds. Now we move to the one that Firefox uses after 10 seconds.
- LiveKit's offer to a listener couldn't connect over TCP alone. Only the side that nominates opened TCP connections, and here that is LiveKit. Now either side does.
- After an ICE restart we no longer took audio from the old address. Chrome sends one more packet of each track from there. The old address now counts for three more seconds.

## What is missing

The first ones stop the most calls.

1. **Our own public address.** We learn it from a TURN server, but there is no way to name a STUN server. Behind a home router without either, the other side has to be the one that can be reached.
2. **TURN over TLS, and TURN servers with a host name.** A network that lets only HTTPS through can't be used. There is no TLS and no name resolution yet.
3. **Asking again for lost packets** (NACK, RTX) and Opus's own copy of the last frame (FEC). A lost packet stays lost.
4. **A reason for `DtlsFailed`.** The caller learns that the handshake failed, not whether it was the fingerprint, the cipher or an alert from the other side.
5. **DTLS 1.3.** Everything we met still speaks 1.2.
6. **More than one speaker in `apps/`.** `lib/rtc` takes up to 16 tracks. A conversation in the parrot and the studio has one.
7. Smaller things: candidates with a `.local` name are skipped, so the other side has to reach us first. IPv6 was not tried, and neither were TURN servers other than Pion's and ours. We can't take a track of ours away again, only the other side can. If only the SCTP of the other side dies, its data channels stay silent until the call ends. We send Opus as one channel at 32 kbit/s, whatever the other side asks for.

## Try it again

`rtc_echo` prints a URL, answers each offer posted there and sends all audio and messages back. `rtc_call` offers like a WHIP or WHEP client, sends a tone on each track and ends with one line of JSON. Later offers of a call go to the `Location` of its first answer.

```sh
blood run --release rtc_echo.main
blood run --release rtc_call.main -- 8889 /room/whip sendonly 5
```

More words change the call:

| Word | What it does |
| --- | --- |
| `tracks=3` | starts with three tracks |
| `data` | sends a message on a data channel every second |
| `more=2` | adds a track after two seconds |
| `restart=2` | starts ICE again after two seconds |
| `tcp` | takes TCP connections too (`rtc_echo` as well) |
| `turn=IP:PORT,NAME,PASSWORD` or `turn-tcp=…` | uses a TURN server (`rtc_echo` as well) |
| `here` | stays on 127.0.0.1 (`rtc_echo` as well) |
| `only=udp`, `only=tcp` or `only=relay` | lets nothing else through (`rtc_echo` as well) |

`node --test tools/e2e/rtc.test.mjs` connects the two with each other and both with Chrome. `node --test tools/e2e/turn.test.mjs` does it through our TURN server.
