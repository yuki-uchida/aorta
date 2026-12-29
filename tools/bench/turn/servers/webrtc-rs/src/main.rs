//! The smallest TURN server around the `turn` crate of webrtc-rs: `webrtc-rs PORT [THREADS]`.
//! THREADS is the number of tokio worker threads; the default is one per logical CPU.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use socket2::SockRef;
use tokio::net::UdpSocket;
use turn::auth::{generate_auth_key, AuthHandler};
use turn::relay::relay_static::RelayAddressGeneratorStatic;
use turn::server::config::{ConnConfig, ServerConfig};
use turn::server::Server;
use util::vnet::net::Net;

const REALM: &str = "bench";

/// One user, its long-term key computed once.
struct OneUser(Vec<u8>);

impl AuthHandler for OneUser {
    fn auth_handle(&self, username: &str, _: &str, _: SocketAddr) -> Result<Vec<u8>, turn::Error> {
        if username == "user" {
            Ok(self.0.clone())
        } else {
            Err(turn::Error::ErrNoSuchUser)
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let port: u16 = args.next().ok_or("usage: webrtc-rs PORT [THREADS]")?.parse()?;
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    if let Some(threads) = args.next() {
        runtime.worker_threads(threads.parse()?);
    }
    runtime.enable_all().build()?.block_on(serve(port))
}

async fn serve(port: u16) -> Result<(), Box<dyn std::error::Error>> {
    let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let socket = UdpSocket::bind((loopback, port)).await?;
    // All clients share this socket, and Windows gives it only 64 KiB by default: less than the packets 100 busy clients have on the way.
    SockRef::from(&socket).set_recv_buffer_size(4 << 20)?;
    SockRef::from(&socket).set_send_buffer_size(4 << 20)?;
    keep_receiving(&socket)?;
    let _server = Server::new(ServerConfig {
        conn_configs: vec![ConnConfig {
            conn: Arc::new(socket),
            relay_addr_generator: Box::new(RelayAddressGeneratorStatic {
                relay_address: loopback,
                address: loopback.to_string(),
                net: Arc::new(Net::new(None)),
            }),
        }],
        realm: REALM.to_owned(),
        auth_handler: Arc::new(OneUser(generate_auth_key("user", REALM, "pass"))),
        // Zero means the default of the RFC, ten minutes.
        channel_bind_timeout: Duration::from_secs(0),
        alloc_close_notify: None,
    })
    .await?;
    std::future::pending().await
}

/// On Windows, the ICMP answer of a client that has gone makes the next receive fail, and the crate
/// stops reading for good at any error. This switches that report off (SIO_UDP_CONNRESET).
#[cfg(windows)]
fn keep_receiving(socket: &UdpSocket) -> std::io::Result<()> {
    use std::os::windows::io::{AsRawSocket, RawSocket};

    #[link(name = "ws2_32")]
    extern "system" {
        fn WSAIoctl(
            socket: RawSocket,
            code: u32,
            input: *const u32,
            input_len: u32,
            output: *mut u8,
            output_len: u32,
            returned: *mut u32,
            overlapped: *mut u8,
            completion: *mut u8,
        ) -> i32;
    }
    const SIO_UDP_CONNRESET: u32 = 0x9800_000C;

    let off = 0u32;
    let mut returned = 0u32;
    // SAFETY: the socket is open, and the pointers are valid for the lengths given or null.
    let failed = unsafe {
        WSAIoctl(
            socket.as_raw_socket(),
            SIO_UDP_CONNRESET,
            &off,
            4,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if failed != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn keep_receiving(_: &UdpSocket) -> std::io::Result<()> {
    Ok(())
}
