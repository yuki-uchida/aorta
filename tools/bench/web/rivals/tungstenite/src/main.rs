//! What one request and one message of 640 bytes cost with `httparse` and `tungstenite`, without sockets.
//! `inside inside` prints the lines that `own inside` prints.
use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Instant;

use tungstenite::protocol::{Role, WebSocket, WebSocketConfig};

const ROUNDS: usize = 101;
const BATCH: u64 = 2000;
const MESSAGE: usize = 640;
const REQUEST: &[u8] = b"GET / HTTP/1.1\r\nHost: 127.0.0.1:46150\r\nConnection: keep-alive\r\nCache-Control: max-age=0\r\nUpgrade-Insecure-Requests: 1\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36\r\nAccept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8\r\nSec-Fetch-Site: none\r\nSec-Fetch-Mode: navigate\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-US,en;q=0.9\r\n\r\n";

struct Counting;
static ALLOCATIONS: AtomicU64 = AtomicU64::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        unsafe { System.realloc(ptr, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A socket in memory: one frame to read, and what was written.
struct Wire {
    frame: Vec<u8>,
    at: usize,
    out: Vec<u8>,
}

impl Read for Wire {
    fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
        let n = into.len().min(self.frame.len() - self.at);
        if n == 0 {
            return Err(std::io::ErrorKind::WouldBlock.into());
        }
        into[..n].copy_from_slice(&self.frame[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

impl Write for Wire {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.out.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn measure(work: &str, mut op: impl FnMut()) {
    let mut times = [0u64; ROUNDS];
    let mut allocations = 0;
    for time in &mut times {
        let before = ALLOCATIONS.load(Relaxed);
        let began = Instant::now();
        for _ in 0..BATCH {
            op();
        }
        *time = began.elapsed().as_nanos() as u64;
        allocations += ALLOCATIONS.load(Relaxed) - before;
    }
    times.sort_unstable();
    println!(
        "{{\"work\":\"{work}\",\"ns_per_op\":{},\"best_ns\":{},\"allocs_per_op\":{}}}",
        times[ROUNDS / 2] / BATCH,
        times[0] / BATCH,
        allocations / (ROUNDS as u64 * BATCH)
    );
}

fn main() {
    let body: Vec<u8> = (0..1024).map(|i| b'a' + (i % 26) as u8).collect();
    let mut out = Vec::with_capacity(2048);
    measure("inside_request", || {
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut request = httparse::Request::new(&mut headers);
        assert!(request.parse(black_box(REQUEST)).expect("a request").is_complete());
        assert_eq!(request.headers.len(), 10);
        black_box(&request);
        out.clear();
        out.extend_from_slice(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 1024\r\n\r\n");
        out.extend_from_slice(&body);
        black_box(&out);
    });

    let mask = [0x12, 0x34, 0x56, 0x78];
    let mut frame = vec![0x82, 0x80 | 126, (MESSAGE >> 8) as u8, (MESSAGE & 0xff) as u8];
    frame.extend_from_slice(&mask);
    frame.extend((0..MESSAGE).map(|i| i as u8 ^ mask[i & 3]));
    let wire = Wire { frame, at: 0, out: Vec::with_capacity(2048) };
    // As the server of hyper sets it up: the default buffer for reading is 128 KiB.
    #[cfg(not(feature = "old_config"))]
    let config = WebSocketConfig::default().read_buffer_size(4096);
    #[cfg(feature = "old_config")]
    let config = WebSocketConfig::default();
    let mut ws = WebSocket::from_raw_socket(wire, Role::Server, Some(config));
    measure("inside_message", || {
        ws.get_mut().at = 0;
        ws.get_mut().out.clear();
        let message = ws.read().expect("a message");
        ws.send(message).expect("sent");
        assert_eq!(ws.get_ref().out.len(), MESSAGE + 4);
    });
}
