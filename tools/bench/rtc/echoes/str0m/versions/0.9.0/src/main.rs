//! WebRTC echo with str0m in RTP mode: one thread, one UDP socket for all calls.

use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::os::windows::io::{AsRawSocket, RawSocket};
use std::time::{Duration, Instant};

use str0m::change::SdpOffer;
use str0m::channel::ChannelId;
use str0m::net::{Protocol, Receive};
use str0m::config::CryptoProvider;
use str0m::{Candidate, Event, Input, Output, Rtc, RtcConfig};

const MAX_CALLS: usize = 200;
/// A call that has sent nothing for this long is gone.
const SILENCE: Duration = Duration::from_secs(20);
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
    rtc: Rtc,
    deadline: Instant,
    heard: Instant,
    queue: VecDeque<(ChannelId, bool, Vec<u8>)>,
    queued: usize,
}

impl Call {
    /// Sends everything the call has to send and echoes what it received.
    fn drive(&mut self, udp: &UdpSocket) {
        loop {
            self.flush();
            match self.rtc.poll_output() {
                Ok(Output::Transmit(t)) => {
                    let _ = udp.send_to(&t.contents, t.destination);
                }
                Ok(Output::Timeout(at)) => {
                    self.deadline = at;
                    return;
                }
                Ok(Output::Event(Event::RtpPacket(packet))) => {
                    let mut api = self.rtc.direct_api();
                    let Some(mid) = api.stream_rx(&packet.header.ssrc).map(|s| s.mid()) else {
                        continue;
                    };
                    if let Some(tx) = api.stream_tx_by_mid(mid, None) {
                        let _ = tx.write_rtp(
                            packet.header.payload_type,
                            packet.seq_no,
                            packet.header.timestamp,
                            packet.timestamp,
                            false,
                            Default::default(),
                            false,
                            packet.payload,
                        );
                    }
                }
                Ok(Output::Event(Event::ChannelData(message))) => {
                    if self.queued + message.data.len() <= MAX_QUEUED {
                        self.queued += message.data.len();
                        self.queue.push_back((message.id, message.binary, message.data));
                    }
                }
                Ok(Output::Event(_)) => {}
                Err(_) => {
                    self.rtc.disconnect();
                    return;
                }
            }
        }
    }

    /// Writes waiting messages while the send buffer takes them.
    fn flush(&mut self) {
        while let Some((id, binary, data)) = self.queue.front() {
            if let Some(mut channel) = self.rtc.channel(*id) {
                if matches!(channel.write(*binary, data), Ok(n) if n < data.len()) {
                    return;
                }
            }
            self.queued -= data.len();
            self.queue.pop_front();
        }
    }
}

struct Echo {
    udp: UdpSocket,
    host: SocketAddr,
    calls: Vec<Option<Call>>,
    by_source: HashMap<SocketAddr, usize>,
}

impl Echo {
    fn receive(&mut self, data: &[u8], source: SocketAddr, now: Instant) {
        let Ok(contents) = data.try_into() else {
            return;
        };
        let receive = Receive {
            proto: Protocol::Udp,
            source,
            destination: self.host,
            contents,
        };
        let input = Input::Receive(now, receive);
        let accepts = |call: &Option<Call>| call.as_ref().is_some_and(|c| c.rtc.accepts(&input));
        let known = self.by_source.get(&source).copied();
        let index = match known.filter(|&i| accepts(&self.calls[i])) {
            Some(i) => i,
            None => {
                let Some(i) = self.calls.iter().position(accepts) else {
                    return;
                };
                self.by_source.insert(source, i);
                i
            }
        };
        let Some(call) = &mut self.calls[index] else {
            return;
        };
        call.heard = now;
        if call.rtc.handle_input(input).is_err() {
            call.rtc.disconnect();
        }
        call.drive(&self.udp);
    }

    fn timers(&mut self, now: Instant) {
        let mut removed = false;
        for slot in &mut self.calls {
            let Some(call) = slot else { continue };
            if call.deadline <= now {
                if call.rtc.handle_input(Input::Timeout(now)).is_err() {
                    call.rtc.disconnect();
                }
                call.drive(&self.udp);
            }
            if !call.rtc.is_alive() || now.duration_since(call.heard) > SILENCE {
                *slot = None;
                removed = true;
            }
        }
        if removed {
            let calls = &self.calls;
            self.by_source.retain(|_, &mut i| calls[i].is_some());
        }
    }

    fn accept_offer(&self, offer: &str, now: Instant) -> Option<(Call, String)> {
        let offer = SdpOffer::from_sdp_string(offer).ok()?;
        let mut rtc = RtcConfig::new()
            .clear_codecs()
            .enable_opus(true)
            .set_rtp_mode(true)
            .set_ice_lite(true)
            .build();
        rtc.add_local_candidate(Candidate::host(self.host, "udp").ok()?);
        let answer = rtc.sdp_api().accept_offer(offer).ok()?.to_sdp_string();
        let call = Call {
            rtc,
            deadline: now,
            heard: now,
            queue: VecDeque::new(),
            queued: 0,
        };
        Some((call, answer))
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
        let accepted = free.and_then(|i| Some((i, self.accept_offer(&offer, now)?)));
        let Some((index, (mut call, answer))) = accepted else {
            let _ = stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        };
        call.drive(&self.udp);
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
    CryptoProvider::WinCrypto.install_process_default();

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
    };

    let mut fds = [echo.udp.as_raw_socket(), tcp.as_raw_socket()].map(|socket| PollFd {
        socket,
        events: POLL_IN,
        revents: 0,
    });
    let mut buffer = vec![0; 2048];
    loop {
        let deadline = echo.calls.iter().flatten().map(|c| c.deadline).min();
        let timeout_ms = deadline.map_or(-1, |at| {
            let wait = at.saturating_duration_since(Instant::now());
            // Rounded up, and never so long that a silent call stays.
            wait.min(SILENCE).as_micros().div_ceil(1000) as i32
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
