//! echo_mio PORT: sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP. One thread and mio's `Poll`.

use mio::net::{TcpListener, TcpStream, UdpSocket};
use mio::{Events, Interest, Poll, Token};
use std::io::{ErrorKind, Read, Write};
use std::net::Ipv4Addr;

const LISTENER: Token = Token(usize::MAX);
const UDP: Token = Token(usize::MAX - 1);

struct Conn {
    stream: TcpStream,
    /// What didn't go out yet.
    pending: Vec<u8>,
    /// Whether it waits to write. Asked only while something is left: on Windows a socket that could be written to
    /// all along is reported again after every read that found nothing.
    writing: bool,
}

/// Sends what is left over, then reads until there is nothing more, which `mio` asks for. False when the connection
/// is over.
fn serve(conn: &mut Conn, buffer: &mut [u8]) -> bool {
    while !conn.pending.is_empty() {
        match conn.stream.write(&conn.pending) {
            Ok(n) => drop(conn.pending.drain(..n)),
            Err(e) if e.kind() == ErrorKind::WouldBlock => break,
            Err(_) => return false,
        }
    }
    loop {
        match conn.stream.read(buffer) {
            Ok(0) => return false,
            Ok(n) => {
                let mut sent = 0;
                if conn.pending.is_empty() {
                    match conn.stream.write(&buffer[..n]) {
                        Ok(m) => sent = m,
                        Err(e) if e.kind() == ErrorKind::WouldBlock => {}
                        Err(_) => return false,
                    }
                }
                conn.pending.extend_from_slice(&buffer[sent..n]);
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => return true,
            Err(_) => return false,
        }
    }
}

fn main() {
    let port: u16 = std::env::args().nth(1).and_then(|a| a.parse().ok()).filter(|&p| p != 0).expect("echo_mio PORT");
    let here = (Ipv4Addr::LOCALHOST, port).into();
    let mut poll = Poll::new().unwrap();
    let mut listener = TcpListener::bind(here).unwrap();
    let mut udp = UdpSocket::bind(here).unwrap();
    poll.registry().register(&mut listener, LISTENER, Interest::READABLE).unwrap();
    poll.registry().register(&mut udp, UDP, Interest::READABLE).unwrap();
    let mut conns: Vec<Option<Conn>> = Vec::new();
    let mut free = Vec::new();
    let mut events = Events::with_capacity(1024);
    let mut buffer = vec![0u8; 65536];
    loop {
        if let Err(e) = poll.poll(&mut events, None) {
            assert!(e.kind() == ErrorKind::Interrupted, "{e}");
        }
        for event in &events {
            match event.token() {
                LISTENER => {
                    while let Ok((mut stream, _)) = listener.accept() {
                        stream.set_nodelay(true).ok();
                        let slot = free.pop().unwrap_or_else(|| {
                            conns.push(None);
                            conns.len() - 1
                        });
                        poll.registry().register(&mut stream, Token(slot), Interest::READABLE).unwrap();
                        conns[slot] = Some(Conn { stream, pending: Vec::new(), writing: false });
                    }
                }
                UDP => loop {
                    match udp.recv_from(&mut buffer) {
                        Ok((n, from)) => drop(udp.send_to(&buffer[..n], from)),
                        Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                        Err(_) => {}
                    }
                },
                Token(slot) => {
                    let Some(conn) = conns[slot].as_mut() else { continue };
                    if !serve(conn, &mut buffer) {
                        conns[slot] = None;
                        free.push(slot);
                        continue;
                    }
                    let writing = !conn.pending.is_empty();
                    if writing != conn.writing {
                        let interest = if writing { Interest::READABLE | Interest::WRITABLE } else { Interest::READABLE };
                        poll.registry().reregister(&mut conn.stream, Token(slot), interest).unwrap();
                        conn.writing = writing;
                    }
                }
            }
        }
    }
}
