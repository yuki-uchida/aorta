// echo.mjs PORT: a WebRTC echo built on werift.
import { createServer } from "node:net";
import { RTCPeerConnection, useOPUS } from "werift";

const MAX_REQUEST = 1 << 16;

const CONFIGURATION = {
  codecs: { audio: [useOPUS()], video: [] },
  headerExtensions: { audio: [], video: [] },
  bundlePolicy: "max-bundle",
  iceServers: [],
  iceUseDefaultStunServer: false,
  iceInterfaceAddresses: { udp4: "127.0.0.1" },
  // Before 0.29, loopback is only a candidate when it is named here.
  iceAdditionalHostAddresses: ["127.0.0.1"],
  iceUseIpv6: false,
  // One DTLS certificate for the whole process instead of a key pair per call.
  certificateScope: "process",
  maxMessageSize: 65536,
  // An echo needs neither bandwidth estimation nor packets kept for retransmission.
  bandwidthEstimator: false,
  retransmissionHistory: { maxPackets: 1 },
};

async function answer(offer) {
  const call = new RTCPeerConnection(CONFIGURATION);
  const close = () => call.close().catch(() => {});

  call.onDataChannel.subscribe((channel) => {
    channel.onMessage.subscribe((message) => {
      if (channel.readyState === "open") channel.send(message);
    });
  });
  call.onTransceiverAdded.subscribe((transceiver) => {
    transceiver.setDirection("sendrecv");
    transceiver.onTrack.subscribe((track) => {
      track.onReceiveRtp.subscribe((rtp) => transceiver.sender.sendRtp(rtp).catch(() => {}));
    });
  });
  // Consent expiry ends here.
  call.connectionStateChange.subscribe((state) => {
    if (state === "failed") close();
  });

  try {
    await call.setRemoteDescription({ type: "offer", sdp: offer });
    // close_notify closes only the DTLS transport, not the connection.
    for (const transport of call.dtlsTransports) {
      transport.onStateChange.subscribe((state) => {
        if (state === "closed") close();
      });
    }
    await call.setLocalDescription(await call.createAnswer());
  } catch (error) {
    await close();
    throw error;
  }
  return call.localDescription.sdp;
}

function respond(socket, status, sdp) {
  socket.end(
    `HTTP/1.1 ${status}\r\nContent-Type: application/sdp\r\n` +
      `Content-Length: ${Buffer.byteLength(sdp)}\r\nConnection: close\r\n\r\n${sdp}`,
  );
}

function serve(socket) {
  let request = Buffer.alloc(0);
  socket.setTimeout(30_000, () => socket.destroy());
  socket.on("error", () => {});
  socket.on("data", function onData(chunk) {
    request = Buffer.concat([request, chunk]);
    if (request.length > MAX_REQUEST) return socket.destroy();
    const end = request.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = /^content-length:\s*(\d+)/im.exec(request.toString("latin1", 0, end));
    const body = request.subarray(end + 4);
    if (!length || body.length < Number(length[1])) return;
    socket.off("data", onData);
    answer(body.toString("utf8", 0, Number(length[1]))).then(
      (sdp) => respond(socket, "201 Created", sdp),
      () => respond(socket, "400 Bad Request", ""),
    );
  });
}

createServer(serve).listen(Number(process.argv[2]), "127.0.0.1");
