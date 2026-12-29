//! echo_tokio PORT: sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP. The current-thread runtime,
//! or with the feature `multi` the default runtime with a worker for each processor.

use std::io::ErrorKind;
use std::net::Ipv4Addr;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream, UdpSocket};

/// A buffer on the stack that no task holds while it waits, so an idle connection costs only its task.
fn read_and_echo(stream: &TcpStream) -> std::io::Result<Option<Vec<u8>>> {
    let mut buffer = [0u8; 16384];
    let n = stream.try_read(&mut buffer)?;
    if n == 0 {
        return Ok(None);
    }
    let sent = match stream.try_write(&buffer[..n]) {
        Ok(sent) => sent,
        Err(e) if e.kind() == ErrorKind::WouldBlock => 0,
        Err(e) => return Err(e),
    };
    Ok(Some(buffer[sent..n].to_vec()))
}

async fn echo(mut stream: TcpStream) {
    stream.set_nodelay(true).ok();
    while stream.readable().await.is_ok() {
        match read_and_echo(&stream) {
            Ok(Some(rest)) => {
                if !rest.is_empty() && stream.write_all(&rest).await.is_err() {
                    return;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {}
            Ok(None) | Err(_) => return,
        }
    }
}

async fn datagrams(socket: UdpSocket) {
    let mut buffer = [0u8; 2048];
    loop {
        if let Ok((n, from)) = socket.recv_from(&mut buffer).await {
            socket.send_to(&buffer[..n], from).await.ok();
        }
    }
}

async fn serve(port: u16) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    tokio::spawn(datagrams(socket));
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(echo(stream));
        }
    })
    .await
    .unwrap();
}

fn main() {
    let port: u16 = std::env::args().nth(1).and_then(|a| a.parse().ok()).filter(|&p| p != 0).expect("tokio PORT");
    #[cfg(feature = "multi")]
    let mut builder = tokio::runtime::Builder::new_multi_thread();
    #[cfg(not(feature = "multi"))]
    let mut builder = tokio::runtime::Builder::new_current_thread();
    builder.enable_io().build().unwrap().block_on(serve(port));
}
