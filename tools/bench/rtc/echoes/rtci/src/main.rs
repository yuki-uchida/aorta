//! WebRTC echo with rtci, sans-I/O: one thread, one UDP socket for all calls.

use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::os::windows::io::{AsRawSocket, RawSocket};
use std::time::{Duration, Instant};

use bytes::BytesMut;
use rtci::data_channel::RTCDataChannelMessage;
use rtci::data_channel::RTCDataChannelId;
use rtci::media_stream::MediaStreamTrack;
use rtci::peer_connection::configuration::media_engine::{MediaEngine, MIME_TYPE_OPUS};
use rtci::peer_connection::configuration::setting_engine::{IceSettings, SettingEngineBuilder};
use rtci::peer_connection::event::{RTCDataChannelEvent, RTCPeerConnectionEvent};
use rtci::peer_connection::message::RTCMessage;
use rtci::peer_connection::sdp::RTCSessionDescription;
use rtci::peer_connection::state::RTCPeerConnectionState;
use rtci::peer_connection::transport::{
    CandidateConfig, CandidateHostConfig, RTCIceCandidate, RTCIceCandidateInit,
};
use rtci::peer_connection::{RTCPeerConnection, RTCPeerConnectionBuilder};
use rtci::rtp_transceiver::rtp_sender::{
    RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
    RtpCodecKind,
};
use rtci::rtp_transceiver::RTCRtpSenderId;
use rtci::sansio::Protocol;
use rtci::shared::{TaggedBytesMut, TransportContext, TransportProtocol};

/// 200 calls, and as many that have ended and are not yet found to be silent.
const MAX_CALLS: usize = 400;
/// A call that has not connected after this long never will.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Most bytes of data channel messages that wait for room in one call.
const MAX_QUEUED: usize = 4 << 20;

#[repr(C)]
struct PollFd {
    socket: RawSocket,
    events: i16,
    revents: i16,
}

const POLL_IN: i16 = 0x0100;

#[link(name = "ws2_32")]
extern "system" {
    fn WSAPoll(fds: *mut PollFd, count: u32, timeout_ms: i32) -> i32;
    fn setsockopt(socket: RawSocket, level: i32, name: i32, value: *const i32, len: i32) -> i32;
}

/// Room for the bursts of all calls on the one socket.
fn enlarge_buffers(socket: &UdpSocket) {
    const SOL_SOCKET: i32 = 0xffff;
    for option in [0x1001 /* SO_SNDBUF */, 0x1002 /* SO_RCVBUF */] {
        let size: i32 = 8 << 20;
        // SAFETY: the socket is open and the value is a live i32 of the length given.
        unsafe { setsockopt(socket.as_raw_socket(), SOL_SOCKET, option, &size, 4) };
    }
}

struct Call {
    pc: RTCPeerConnection,
    ufrag: String,
    audio: Option<(RTCRtpSenderId, u32)>,
    deadline: Option<Instant>,
    started: Instant,
    connected: bool,
    ended: bool,
    queue: VecDeque<(RTCDataChannelId, RTCDataChannelMessage)>,
    queued: usize,
}

impl Call {
    /// Echoes what has arrived and sends everything the call has to send.
    fn drive(&mut self, udp: &UdpSocket, now: Instant) {
        while let Some(event) = self.pc.poll_event() {
            match event {
                RTCPeerConnectionEvent::OnConnectionStateChangeEvent(state) => match state {
                    RTCPeerConnectionState::Connected => self.connected = true,
                    RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed => {
                        self.ended = true;
                    }
                    // Not on Disconnected: a live call passes through it and comes back.
                    _ => {}
                },
                // A channel that closes ends the call: the DTLS close_notify of the peer
                // shows here.
                RTCPeerConnectionEvent::OnDataChannel(RTCDataChannelEvent::OnClose(_)) => {
                    self.ended = true;
                }
                _ => {}
            }
        }
        while let Some(read) = self.pc.poll_read() {
            match read.message {
                RTCMessage::RtpPacket(_, mut packet) => {
                    let Some((sender, ssrc)) = self.audio else {
                        continue;
                    };
                    packet.header.ssrc = ssrc;
                    if let Some(mut sender) = self.pc.rtp_sender(sender) {
                        // Fails only until the connection is up.
                        let _ = sender.write_rtp(now, packet);
                    }
                }
                RTCMessage::DataChannelMessage(id, message) => {
                    if self.queued + message.data.len() <= MAX_QUEUED {
                        self.queued += message.data.len();
                        self.queue.push_back((id, message));
                    }
                }
                _ => {}
            }
        }
        self.flush(now);
        while let Some(write) = self.pc.poll_write() {
            let _ = udp.send_to(&write.message, write.transport.peer_addr);
        }
        self.deadline = self.pc.poll_timeout();
    }

    /// Writes waiting messages while the send buffer takes them.
    fn flush(&mut self, now: Instant) {
        while let Some((id, message)) = self.queue.front() {
            if let Some(mut channel) = self.pc.data_channel(*id) {
                let sent = match std::str::from_utf8(&message.data) {
                    Ok(text) if message.is_string => channel.send_text(now, text),
                    _ => channel.send(now, BytesMut::from(&message.data[..])),
                };
                if matches!(sent, Err(rtci::Error::ErrDataChannelBufferFull)) {
                    return;
                }
            }
            self.queued -= message.data.len();
            self.queue.pop_front();
        }
    }
}

/// The local user name fragment a STUN request is for (RFC 8445 §7.2.2).
fn stun_ufrag(data: &[u8]) -> Option<&str> {
    if data.len() < 20 || data[0] > 1 || data[4..8] != [0x21, 0x12, 0xa4, 0x42] {
        return None;
    }
    let mut rest = &data[20..];
    while rest.len() >= 4 {
        let kind = u16::from_be_bytes([rest[0], rest[1]]);
        let length = usize::from(u16::from_be_bytes([rest[2], rest[3]]));
        let value = rest.get(4..4 + length)?;
        if kind == 0x0006 {
            return std::str::from_utf8(value).ok()?.split(':').next();
        }
        rest = rest.get(4 + length.next_multiple_of(4)..)?;
    }
    None
}

struct Echo {
    udp: UdpSocket,
    host: SocketAddr,
    calls: Vec<Option<Call>>,
    by_source: HashMap<SocketAddr, usize>,
    made: u32,
}

impl Echo {
    fn receive(&mut self, data: &[u8], source: SocketAddr, now: Instant) {
        if let Some(ufrag) = stun_ufrag(data) {
            let found = self
                .calls
                .iter()
                .position(|c| c.as_ref().is_some_and(|c| c.ufrag == ufrag));
            if let Some(index) = found {
                self.by_source.insert(source, index);
            }
        }
        let Some(&index) = self.by_source.get(&source) else {
            return;
        };
        let Some(call) = &mut self.calls[index] else {
            return;
        };
        let _ = call.pc.handle_read(TaggedBytesMut {
            now,
            transport: TransportContext {
                local_addr: self.host,
                peer_addr: source,
                transport_protocol: TransportProtocol::UDP,
                ecn: None,
            },
            message: BytesMut::from(data),
        });
        call.drive(&self.udp, now);
    }

    fn timers(&mut self, now: Instant) {
        let mut removed = false;
        for slot in &mut self.calls {
            let Some(call) = slot else { continue };
            if call.deadline.is_some_and(|at| at <= now) {
                let _ = call.pc.handle_timeout(now);
                call.drive(&self.udp, now);
            }
            let stuck = !call.connected && now.duration_since(call.started) > CONNECT_TIMEOUT;
            if call.ended || stuck {
                let _ = call.pc.close();
                call.drive(&self.udp, now);
                *slot = None;
                removed = true;
            }
        }
        if removed {
            let calls = &self.calls;
            self.by_source.retain(|_, &mut i| calls[i].is_some());
        }
    }

    fn accept_offer(&mut self, offer: String, now: Instant) -> rtci::Result<(Call, String)> {
        let has_audio = offer.contains("\nm=audio");
        let opus = RTCRtpCodec {
            mime_type: MIME_TYPE_OPUS.to_owned(),
            clock_rate: 48000,
            channels: 2,
            sdp_fmtp_line: String::new(),
            rtcp_feedback: vec![],
        };
        let mut media = MediaEngine::default();
        media.register_codec(
            RTCRtpCodecParameters {
                rtp_codec: opus.clone(),
                payload_type: 111,
                ..Default::default()
            },
            RtpCodecKind::Audio,
        )?;
        // Full ICE, the default. A call that falls silent fails after 5 + 10 s, not 5 + 25.
        let settings = SettingEngineBuilder::new().with_ice(IceSettings::default().with_timeouts(
            None,
            Some(Duration::from_secs(10)),
            None,
        ));
        // No interceptors: no NACK, no reports, no feedback.
        let mut pc = RTCPeerConnectionBuilder::new()
            .with_media_engine(media)
            .with_setting_engine(settings.build())
            .build(now)?;

        pc.set_remote_description(now, RTCSessionDescription::offer(offer)?)?;
        self.made += 1;
        let ssrc = 0x5eed_0000 + self.made;
        let audio = if has_audio {
            let track = MediaStreamTrack::new(
                "echo".to_owned().into(),
                "audio".to_owned(),
                "audio".to_owned(),
                RtpCodecKind::Audio,
                vec![RTCRtpEncodingParameters {
                    rtp_coding_parameters: RTCRtpCodingParameters {
                        ssrc: Some(ssrc),
                        ..Default::default()
                    },
                    codec: opus,
                    ..Default::default()
                }],
            );
            Some((pc.add_track(track)?, ssrc))
        } else {
            None
        };
        let answer = pc.create_answer(None)?;
        pc.set_local_description(now, answer)?;
        let host = CandidateHostConfig {
            base_config: CandidateConfig {
                network: "udp".to_owned(),
                address: self.host.ip().to_string(),
                port: self.host.port(),
                component: 1,
                ..Default::default()
            },
            ..Default::default()
        }
        .new_candidate_host()?;
        pc.add_local_candidate(RTCIceCandidate::from(&host).to_json()?)?;
        // The empty candidate ends the gathering.
        pc.add_local_candidate(RTCIceCandidateInit::default())?;
        let answer = pc.local_description().map_or_else(String::new, |d| d.sdp);
        let ufrag = answer
            .lines()
            .find_map(|line| line.strip_prefix("a=ice-ufrag:"))
            .unwrap_or_default()
            .to_owned();
        let call = Call {
            pc,
            ufrag,
            audio,
            deadline: Some(now),
            started: now,
            connected: false,
            ended: false,
            queue: VecDeque::new(),
            queued: 0,
        };
        Ok((call, answer))
    }

    fn signal(&mut self, mut stream: TcpStream, now: Instant) {
        let Some(offer) = read_offer(&mut stream) else {
            return;
        };
        let free = match self.calls.iter().position(Option::is_none) {
            Some(i) => Some(i),
            None if self.calls.len() < MAX_CALLS => {
                self.calls.push(None);
                Some(self.calls.len() - 1)
            }
            None => None,
        };
        let accepted = free.and_then(|i| Some((i, self.accept_offer(offer, now).ok()?)));
        let Some((index, (mut call, answer))) = accepted else {
            let _ = stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        };
        call.drive(&self.udp, now);
        self.calls[index] = Some(call);
        let _ = write!(
            stream,
            "HTTP/1.1 201 Created\r\nContent-Type: application/sdp\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
            answer.len()
        );
    }
}

/// Reads one request and gives its body.
fn read_offer(stream: &mut TcpStream) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
    let mut request = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let n = stream.read(&mut chunk).ok().filter(|&n| n > 0)?;
        request.extend_from_slice(&chunk[..n]);
        if request.len() > 1 << 16 {
            return None;
        }
        let text = std::str::from_utf8(&request).ok()?;
        let Some((head, body)) = text.split_once("\r\n\r\n") else {
            continue;
        };
        let length: usize = head.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse().ok())?
        })?;
        if body.len() >= length {
            return body.get(..length).map(str::to_string);
        }
    }
}

fn main() {
    let port: u16 = std::env::args()
        .nth(1)
        .and_then(|a| a.parse().ok())
        .expect("usage: echo PORT");
    let tcp = TcpListener::bind(("127.0.0.1", port)).expect("TCP port");
    let udp = UdpSocket::bind(("127.0.0.1", 0)).expect("UDP socket");
    tcp.set_nonblocking(true).expect("nonblocking");
    udp.set_nonblocking(true).expect("nonblocking");
    enlarge_buffers(&udp);
    let host = udp.local_addr().expect("address");
    let mut echo = Echo {
        udp,
        host,
        calls: Vec::new(),
        by_source: HashMap::new(),
        made: 0,
    };

    let mut fds = [echo.udp.as_raw_socket(), tcp.as_raw_socket()].map(|socket| PollFd {
        socket,
        events: POLL_IN,
        revents: 0,
    });
    let mut buffer = vec![0; 2048];
    loop {
        let deadline = echo.calls.iter().flatten().filter_map(|c| c.deadline).min();
        let timeout_ms = deadline.map_or(-1, |at| {
            let wait = at.saturating_duration_since(Instant::now());
            // Rounded up, and never so long that a stuck call stays.
            wait.min(CONNECT_TIMEOUT).as_micros().div_ceil(1000) as i32
        });
        // SAFETY: `fds` holds two entries that live across the call.
        unsafe { WSAPoll(fds.as_mut_ptr(), fds.len() as u32, timeout_ms) };

        if fds[1].revents != 0 {
            while let Ok((stream, _)) = tcp.accept() {
                echo.signal(stream, Instant::now());
            }
        }
        loop {
            match echo.udp.recv_from(&mut buffer) {
                Ok((n, source)) => echo.receive(&buffer[..n], source, Instant::now()),
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                // Windows reports an ICMP "port unreachable" of an earlier send here.
                Err(_) => {}
            }
        }
        echo.timers(Instant::now());
    }
}
