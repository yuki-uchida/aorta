//! WebRTC echo with webrtc-rs: one peer connection with its own socket per call.

use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_OPUS};
use webrtc::api::setting_engine::SettingEngine;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::data_channel::RTCDataChannel;
use webrtc::ice::mdns::MulticastDnsMode;
use webrtc::ice::network_type::NetworkType;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::{
    RTCRtpCodecCapability, RTCRtpCodecParameters, RTPCodecType,
};
use webrtc::track::track_local::track_local_static_rtp::TrackLocalStaticRTP;
use webrtc::track::track_local::{TrackLocal, TrackLocalWriter};

/// 200 calls, and as many that have ended and are not yet found to be silent.
const MAX_CALLS: usize = 400;
/// A call that has not connected after this long never will.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

static CALLS: AtomicUsize = AtomicUsize::new(0);

/// A channel that closes ends the call: the DTLS close_notify of the peer shows here.
fn echo_channel(channel: &Arc<RTCDataChannel>, ended: Arc<Notify>) {
    let back = Arc::downgrade(channel);
    channel.on_message(Box::new(move |message: DataChannelMessage| {
        let back = back.clone();
        Box::pin(async move {
            let Some(channel) = back.upgrade() else {
                return;
            };
            let _ = match std::str::from_utf8(&message.data) {
                Ok(text) if message.is_string => channel.send_text(text.to_owned()).await,
                _ => channel.send(&message.data).await,
            };
        })
    }));
    channel.on_close(Box::new(move || {
        ended.notify_one();
        Box::pin(async {})
    }));
}

fn opus() -> RTCRtpCodecCapability {
    RTCRtpCodecCapability {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: 48000,
        channels: 2,
        sdp_fmtp_line: String::new(),
        rtcp_feedback: vec![],
    }
}

/// Makes the peer connection of a call and gives its answer. A task closes it when the call ends.
async fn call(offer: String) -> webrtc::error::Result<String> {
    let mut media = MediaEngine::default();
    media.register_codec(
        RTCRtpCodecParameters {
            capability: opus(),
            payload_type: 111,
            ..Default::default()
        },
        RTPCodecType::Audio,
    )?;
    let mut settings = SettingEngine::default();
    // Loopback only: these keep it from binding any other address, mDNS included.
    settings.set_ice_multicast_dns_mode(MulticastDnsMode::Disabled);
    settings.set_include_loopback_candidate(true);
    settings.set_ip_filter(Box::new(|ip| ip == IpAddr::V4(Ipv4Addr::LOCALHOST)));
    settings.set_network_types(vec![NetworkType::Udp4]);
    // A call that falls silent fails after 5 + 10 s, not 5 + 25.
    settings.set_ice_timeouts(None, Some(Duration::from_secs(10)), None);
    // No interceptors: no NACK, no reports, no feedback.
    let api = APIBuilder::new()
        .with_media_engine(media)
        .with_setting_engine(settings)
        .build();
    let pc = Arc::new(api.new_peer_connection(RTCConfiguration::default()).await?);

    let connected = Arc::new(Notify::new());
    let ended = Arc::new(Notify::new());
    let (up, over) = (connected.clone(), ended.clone());
    pc.on_peer_connection_state_change(Box::new(move |state| {
        // Not on Disconnected: a live call passes through it and comes back.
        use RTCPeerConnectionState::{Closed, Connected, Failed};
        match state {
            Connected => up.notify_one(),
            Failed | Closed => over.notify_one(),
            _ => {}
        }
        Box::pin(async {})
    }));
    let over = ended.clone();
    pc.on_data_channel(Box::new(move |channel| {
        echo_channel(&channel, over.clone());
        Box::pin(async {})
    }));

    let answer = negotiate(&pc, offer).await;
    if answer.is_err() {
        pc.close().await?;
        return answer;
    }
    CALLS.fetch_add(1, Ordering::Relaxed);
    tokio::spawn(async move {
        let up = tokio::time::timeout(CONNECT_TIMEOUT, connected.notified()).await;
        if up.is_ok() {
            ended.notified().await;
        }
        let _ = pc.close().await;
        CALLS.fetch_sub(1, Ordering::Relaxed);
    });
    answer
}

async fn negotiate(pc: &RTCPeerConnection, offer: String) -> webrtc::error::Result<String> {
    let output = offer.contains("\nm=audio").then(|| {
        Arc::new(TrackLocalStaticRTP::new(
            opus(),
            "audio".to_owned(),
            "echo".to_owned(),
        ))
    });
    if let Some(output) = output.clone() {
        pc.on_track(Box::new(move |track, _, _| {
            let output = output.clone();
            tokio::spawn(async move {
                // The track writes its own SSRC and payload type.
                while let Ok((packet, _)) = track.read_rtp().await {
                    // Fails only until the connection is up.
                    let _ = output.write_rtp(&packet).await;
                }
            });
            Box::pin(async {})
        }));
    }
    // Added before the offer is applied, as in the library's reflect example: added later, the answer says recvonly.
    if let Some(output) = output {
        pc.add_track(output as Arc<dyn TrackLocal + Send + Sync>)
            .await?;
    }
    pc.set_remote_description(RTCSessionDescription::offer(offer)?)
        .await?;
    let answer = pc.create_answer(None).await?;
    let mut gathered = pc.gathering_complete_promise().await;
    pc.set_local_description(answer).await?;
    let _ = gathered.recv().await;
    Ok(pc
        .local_description()
        .await
        .map_or_else(String::new, |d| d.sdp))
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
