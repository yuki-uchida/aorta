//! WebRTC echo with rustrtc: RTP sent back by the library's own rewrite bridge.
//!
//! certificate-request.patch adds the CertificateRequest the library never sends as DTLS server,
//! without which a caller that must show its certificate (RFC 8827 §6.5) gives up.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rustrtc::config::MediaCapabilities;
use rustrtc::media::track::sample_track;
use rustrtc::media::frame::MediaKind as SampleKind;
use rustrtc::transports::rtp::RtpRewriteBridgeParams;
use rustrtc::{
    AudioCapability, DataChannelEvent, PeerConnection, PeerConnectionEvent,
    PeerConnectionState, RtcConfigurationBuilder, RtpCodecParameters, SdpType, SessionDescription,
    TransceiverDirection,
};
use rustrtc::transports::sctp::DataChannel;
use tokio::net::{TcpListener, TcpStream};

const MAX_CALLS: usize = 200;
/// A call that has not connected after this long never will.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

static CALLS: AtomicUsize = AtomicUsize::new(0);

/// rustrtc doesn't tell text from binary, so what reads as text goes back as text.
async fn echo_channel(pc: PeerConnection, channel: Arc<DataChannel>) {
    while let Some(event) = channel.recv().await {
        match event {
            DataChannelEvent::Message(data) => {
                let sent = match std::str::from_utf8(&data) {
                    Ok(text) => pc.send_text(channel.id, text).await,
                    Err(_) => pc.send_data(channel.id, &data).await,
                };
                if sent.is_err() {
                    break;
                }
            }
            DataChannelEvent::Close => break,
            _ => {}
        }
    }
}

/// Makes the peer connection of a call and gives its answer. A task closes it when the call ends.
async fn call(offer: String) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let mut config = RtcConfigurationBuilder::new().build();
    config.bind_ip = Some("127.0.0.1".to_owned());
    config.disable_ipv6 = true;
    // No NACK: an audio call can do without.
    config.nack_buffer_size = 0;
    let mut capabilities = MediaCapabilities::default();
    capabilities.audio = vec![AudioCapability::opus()];
    capabilities.video = Vec::new();
    config.media_capabilities = Some(capabilities);

    let pc = PeerConnection::new(config);
    pc.set_remote_description(SessionDescription::parse(SdpType::Offer, &offer)?)
        .await?;
    // A sender that never sends: it gives the answer its SSRC, which the bridge then uses.
    let audio = if offer.contains("\nm=audio") {
        let (source, track, _) = sample_track(SampleKind::Audio, 1);
        let params = RtpCodecParameters {
            payload_type: 111,
            clock_rate: 48000,
            channels: 2,
        };
        let sender = pc.add_track(track, params)?;
        Some((source, sender.ssrc()))
    } else {
        None
    };
    let offered: u32 = offer
        .lines()
        .find_map(|line| line.strip_prefix("a=ssrc:")?.split_whitespace().next()?.parse().ok())
        .unwrap_or(0);
    // Left alone, the answer says sendonly, and the peer then sends nothing.
    for transceiver in pc.get_transceivers() {
        transceiver.set_direction(TransceiverDirection::SendRecv);
    }
    let answer = pc.create_answer().await?;
    pc.set_local_description(answer)?;
    pc.wait_for_gathering_complete().await;
    let answer = pc.local_description().ok_or("no answer")?.to_sdp_string();

    CALLS.fetch_add(1, Ordering::Relaxed);
    tokio::spawn(async move {
        run(&pc, audio.as_ref().map(|&(_, ssrc)| ssrc), offered).await;
        pc.close();
        CALLS.fetch_sub(1, Ordering::Relaxed);
    });
    Ok(answer)
}

/// Lives as long as the call.
async fn run(pc: &PeerConnection, ssrc: Option<u32>, offered: u32) {
    let events = pc.clone();
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            if let PeerConnectionEvent::DataChannel(channel) = event {
                tokio::spawn(echo_channel(events.clone(), channel));
            }
        }
    });
    if tokio::time::timeout(CONNECT_TIMEOUT, pc.wait_for_connected())
        .await
        .map_or(true, |connected| connected.is_err())
    {
        return;
    }
    let mut state = pc.subscribe_peer_state();
    if let Some(out_ssrc) = ssrc {
        if pc.wait_for_rtp_transport_ready(CONNECT_TIMEOUT).await.is_err() {
            return;
        }
        let params = RtpRewriteBridgeParams {
            // The bridge adds this to the SSRC it receives.
            ssrc_offset: out_ssrc.wrapping_sub(offered),
            payload_type: None,
            initial_sequence_number: None,
            initial_timestamp_offset: None,
        };
        if pc.bridge_rtp_with_rewrite_to_self(params).is_err() {
            return;
        }
    }
    while *state.borrow_and_update() == PeerConnectionState::Connected {
        if state.changed().await.is_err() {
            return;
        }
    }
}

/// Reads one request and gives its body.
async fn read_offer(stream: &TcpStream) -> Option<String> {
    let mut request = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        stream.readable().await.ok()?;
        match stream.try_read(&mut chunk) {
            Ok(0) => return None,
            Ok(n) => request.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
            Err(_) => return None,
        }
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

async fn write_all(stream: &TcpStream, mut data: &[u8]) -> std::io::Result<()> {
    while !data.is_empty() {
        stream.writable().await?;
        match stream.try_write(data) {
            Ok(n) => data = &data[n..],
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

async fn signal(stream: TcpStream) {
    let Ok(Some(offer)) = tokio::time::timeout(Duration::from_secs(5), read_offer(&stream)).await
    else {
        return;
    };
    let answer = if CALLS.load(Ordering::Relaxed) < MAX_CALLS {
        call(offer).await.ok()
    } else {
        None
    };
    let response = match answer {
        Some(answer) => format!(
            "HTTP/1.1 201 Created\r\nContent-Type: application/sdp\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
            answer.len()
        ),
        None => "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned(),
    };
    let _ = write_all(&stream, response.as_bytes()).await;
}

fn main() {
    let port: u16 = std::env::args()
        .nth(1)
        .and_then(|a| a.parse().ok())
        .expect("usage: echo PORT");
    // One thread: many cost about half as much CPU again.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        let listener = TcpListener::bind(("127.0.0.1", port)).await.expect("TCP port");
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(signal(stream));
        }
    });
}
