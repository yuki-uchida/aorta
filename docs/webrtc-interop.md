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

Our own caller and our own echo work with each other too. Pion sent the echo 75,000 packets in 37 seconds, about 40 times the normal rate, and got all of them back. So both sides agree on what happens when the 16-bit sequence number starts again and SRTP's rollover counter goes up.

## SFUs

Here we always make the offer.

| Server | We publish | We listen |
| --- | --- | --- |
| MediaMTX 1.23.0 (WHIP and WHEP) | works | works |
| mediasoup 3.40.0 (ICE-lite, either DTLS role, all three codecs) | works | works |
| LiveKit 1.14.1 (`/whip/v1`, and `/rtc/v1` with one connection) | works | works if the track is ready before the answer, see below |

With a browser on the other side of MediaMTX, the codec decides. An SFU passes audio on as it is.

| The browser's codec | Browser to us | Us to browser |
| --- | --- | --- |
| Opus, which Chrome and Firefox choose by themselves | fails, "the answer refuses the audio" | |
| G.722 or PCMU, chosen by the page | works | works |

Janus and other servers that need Linux were not tried.

## Bad networks

A relay between both sides lost, repeated, swapped or delayed datagrams.

- Every call from our caller to our echo connected: 15 each with 5% and with 20% loss each way, with every datagram repeated, with up to 40 ms of reordering and with 300 ms of round trip time.
- An undisturbed call connects in about 0.3 seconds, one with 5% loss in at most 1.4 seconds, one with 20% loss in 2 seconds and sometimes 7.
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

## What is missing

The first ones stop the most calls.

1. **Opus.** Without it we can't hear anyone who publishes through an SFU with the browser's own settings.
2. **A second offer in the same call.** LiveKit adds tracks to a running connection this way. When we listen there, we hear a track only if LiveKit has it ready before it answers. In our tests 10 of 27 listeners stayed silent: LiveKit's answer named no track, and it sent no audio. An ICE restart after a change of network needs a second offer as well.
3. **More than one audio track.** A room with several speakers needs a section or a source for each of them. We take the first section and follow one source.
4. **Data channels.** With two connections, as its older clients use, LiveKit's first offer to a listener has a data channel and no audio. We refuse it.
5. **TURN, and ICE over TCP.** A network that blocks UDP can't be used.
6. **A reason for `DtlsFailed`.** The caller learns that the handshake failed, not whether it was the fingerprint, the cipher or an alert from the other side.
7. **Asking again for lost packets** (NACK and RTX). A lost packet stays lost.
8. **DTLS 1.3.** Everything we met still speaks 1.2.
9. Smaller gaps in ICE: candidates with a `.local` name are skipped, so the other side has to reach us first. Two sides that both insist on controlling don't sort it out. There is no STUN server to ask for our own public address. IPv6 was not tried.

## Try it again

`rtc_echo` prints a URL, answers each offer posted there and sends the audio back. `rtc_call` offers like a WHIP or WHEP client, sends the tone and ends with one line of JSON.

```sh
blood run --release rtc_echo.main
blood run --release rtc_call.main -- 8889 /room/whip sendonly 5
```

`node --test tools/e2e/rtc.test.mjs` connects the two with each other and `rtc_call` with Chrome.
