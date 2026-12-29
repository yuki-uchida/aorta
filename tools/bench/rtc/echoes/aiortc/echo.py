"""echo.py PORT: a WebRTC echo built on aiortc."""

import asyncio
import sys

import aioice.ice
import aiortc
from aiortc import (
    RTCConfiguration,
    RTCPeerConnection,
    RTCSessionDescription,
)
from aiortc.rtp import HeaderExtensions

MAX_OFFER = 1 << 16

# aioice leaves loopback out of its candidates and has no option to choose addresses.
aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]

# aiortc can be told how to bundle since 1.12; before, it bundles what the offer bundles.
bundle = {"bundlePolicy": aiortc.RTCBundlePolicy.MAX_BUNDLE} if hasattr(aiortc, "RTCBundlePolicy") else {}
CONFIGURATION = RTCConfiguration(iceServers=[], **bundle)


def pass_through(transceiver):
    """Sends each RTP payload back instead of queueing it for the jitter buffer and decoder."""
    receiver, sender = transceiver.receiver, transceiver.sender

    async def echo(packet, arrival_time_ms):
        packet.ssrc = sender._ssrc
        packet.extensions = HeaderExtensions()
        try:
            await receiver.transport._send_rtp(packet.serialize())
        except ConnectionError:
            pass

    receiver._handle_rtp_packet = echo


async def answer(offer):
    call = RTCPeerConnection(CONFIGURATION)

    @call.on("datachannel")
    def on_datachannel(channel):
        channel.on("message", channel.send)

    try:
        await call.setRemoteDescription(RTCSessionDescription(offer, "offer"))
        for transceiver in call.getTransceivers():
            transceiver.direction = "sendrecv"
            pass_through(transceiver)
        await call.setLocalDescription(await call.createAnswer())
    except Exception:
        await call.close()
        raise
    # aiortc closes the call itself on close_notify and when consent checks fail.
    return call.localDescription.sdp


async def read_offer(reader):
    length = 0
    while (line := (await reader.readline()).strip()):
        name, _, value = line.partition(b":")
        if name.lower() == b"content-length":
            length = int(value)
    if not 0 <= length <= MAX_OFFER:
        raise ValueError("bad length")
    return (await reader.readexactly(length)).decode()


async def serve(reader, writer):
    try:
        offer = await asyncio.wait_for(read_offer(reader), 30)
        try:
            sdp = (await answer(offer)).encode()
            status = b"201 Created\r\nContent-Type: application/sdp"
        except Exception:
            sdp, status = b"", b"400 Bad Request"
        writer.write(b"HTTP/1.1 %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s" % (status, len(sdp), sdp))
        await writer.drain()
    except (OSError, ValueError, EOFError, asyncio.TimeoutError):
        pass
    finally:
        writer.close()


async def main():
    server = await asyncio.start_server(serve, "127.0.0.1", int(sys.argv[1]), backlog=256)
    await server.serve_forever()


# Windows' default Proactor loop carries far fewer datagrams than the selector loop.
asyncio.run(main(), loop_factory=asyncio.SelectorEventLoop)
