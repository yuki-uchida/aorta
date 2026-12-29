//! WebRTC echo with webrtc-rs: one peer connection with its own socket per call.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rtc::ice::mdns::MulticastDnsMode;
use rtc::media_stream::MediaStreamTrack;
use rtc::peer_connection::configuration::media_engine::{MediaEngine, MIME_TYPE_OPUS};
use rtc::rtp_transceiver::rtp_sender::{
    RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
    RtpCodecKind,
};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::media_stream::track_local::static_rtp::TrackLocalStaticRTP;
use webrtc::media_stream::track_local::TrackLocal;
use webrtc::media_stream::track_remote::{TrackRemote, TrackRemoteEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState,
    RTCPeerConnectionState, RTCSessionDescription, SettingEngineBuilder,
};

/// 200 calls, and as many that have ended and are not yet found to be silent.
const MAX_CALLS: usize = 400;
/// A call that has not connected after this long never will.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

static CALLS: AtomicUsize = AtomicUsize::new(0);

struct Handler {
    output: Option<Arc<TrackLocalStaticRTP>>,
    ssrc: u32,
    gathered: Notify,
    connected: Notify,
    ended: Arc<Notify>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            self.gathered.notify_one();
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        // Not on Disconnected: a live call passes through it and comes back.
        use RTCPeerConnectionState::{Closed, Connected, Failed};
        match state {
            Connected => self.connected.notify_one(),
            Failed | Closed => self.ended.notify_one(),
            _ => {}
        }
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        tokio::spawn(echo_channel(channel, Arc::clone(&self.ended)));
    }

    async fn on_track(&self, track: Arc<dyn TrackRemote>) {
        if let Some(output) = &self.output {
            tokio::spawn(echo_track(track, Arc::clone(output), self.ssrc));
        }
    }
}

/// A channel that closes ends the call: the DTLS close_notify of the peer shows here.
async fn echo_channel(channel: Arc<dyn DataChannel>, ended: Arc<Notify>) {
    while let Some(event) = channel.poll().await {
        match event {
            DataChannelEvent::OnMessage(message) => {
                let sent = match std::str::from_utf8(&message.data) {
                    Ok(text) if message.is_string => channel.send_text(text).await,
                    _ => channel.send(message.data).await,
                };
                if sent.is_err() {
                    break;
                }
            }
            DataChannelEvent::OnClose => break,
            _ => {}
        }
    }
    ended.notify_one();
}

async fn echo_track(track: Arc<dyn TrackRemote>, output: Arc<TrackLocalStaticRTP>, ssrc: u32) {
    while let Some(event) = track.poll().await {
        match event {
            TrackRemoteEvent::OnRtpPacket(mut packet) => {
                packet.header.ssrc = ssrc;
                // Fails only until the connection is up.
                let _ = output.write_rtp(packet).await;
            }
            TrackRemoteEvent::OnEnded => break,
            _ => {}
        }
    }
}

fn opus() -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: 48000,
        channels: 2,
        sdp_fmtp_line: String::new(),
        rtcp_feedback: vec![],
    }
}

/// Makes the peer connection of a call and gives its answer. A task closes it when the call ends.
async fn call(offer: String) -> webrtc::error::Result<String> {
    let has_audio = offer.contains("\nm=audio");
    let ssrc = std::process::id() ^ CALLS.load(Ordering::Relaxed) as u32 ^ 0x5eed_0000;
    let output = has_audio.then(|| {
        Arc::new(TrackLocalStaticRTP::new(MediaStreamTrack::new(
            "echo".to_owned(),
            "audio".to_owned(),
            "audio".to_owned(),
            RtpCodecKind::Audio,
            vec![RTCRtpEncodingParameters {
                rtp_coding_parameters: RTCRtpCodingParameters {
                    ssrc: Some(ssrc),
                    ..Default::default()
                },
                codec: opus(),
                ..Default::default()
            }],
        )))
    });
    let handler = Arc::new(Handler {
        output: output.clone(),
        ssrc,
        gathered: Notify::new(),
        connected: Notify::new(),
        ended: Arc::default(),
    });

    let mut media = MediaEngine::default();
    media.register_codec(
        RTCRtpCodecParameters {
            rtp_codec: opus(),
            payload_type: 111,
            ..Default::default()
        },
        RtpCodecKind::Audio,
    )?;
    // No mDNS: every candidate is an address, and its socket would listen on all of them.
    // No interceptors: no NACK, no reports, no feedback.
    // Full ICE, the default. A call that falls silent fails after 5 + 10 s, not 5 + 25.
    let settings = SettingEngineBuilder::new()
        .with_ice_timeouts(None, Some(Duration::from_secs(10)), None)
        .with_multicast_dns_mode(MulticastDnsMode::Disabled);
    let pc = PeerConnectionBuilder::new()
        .with_media_engine(media)
        .with_setting_engine(settings.build())
        .with_handler(handler.clone())
        .with_udp_addrs(vec!["127.0.0.1:0"])
        .with_data_channel_send_buffer_limit(4 << 20)
        .build()
        .await?;

    let answer = negotiate(&pc, &handler, output, offer).await;
    if answer.is_err() {
        pc.close().await?;
        return answer;
    }
    CALLS.fetch_add(1, Ordering::Relaxed);
    tokio::spawn(async move {
        let connected = tokio::time::timeout(CONNECT_TIMEOUT, handler.connected.notified()).await;
        if connected.is_ok() {
            handler.ended.notified().await;
        }
        let _ = pc.close().await;
        CALLS.fetch_sub(1, Ordering::Relaxed);
    });
    answer
}

async fn negotiate(
    pc: &impl PeerConnection,
    handler: &Handler,
    output: Option<Arc<TrackLocalStaticRTP>>,
    offer: String,
) -> webrtc::error::Result<String> {
    pc.set_remote_description(RTCSessionDescription::offer(offer)?)
        .await?;
    if let Some(output) = output {
        pc.add_track(output as Arc<dyn TrackLocal>).await?;
    }
    let answer = pc.create_answer(None).await?;
    pc.set_local_description(answer).await?;
    handler.gathered.notified().await;
    Ok(pc.local_description().await.map_or_else(String::new, |d| d.sdp))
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
