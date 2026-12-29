use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Async, Fft, FixedAsync, FixedSync, Resampler, SincInterpolationParameters};
use std::time::Instant;

#[path = "../common.rs"]
mod common;

fn new_resampler(down: bool) -> Box<dyn Resampler<f32>> {
    let (from, to, chunk) = if down { (48000, 16000, 960) } else { (16000, 48000, 320) };
    if std::env::var("RUBATO").as_deref() == Ok("sinc") {
        let ratio = to as f64 / from as f64;
        let parameters = SincInterpolationParameters::default();
        Box::new(Async::<f32>::new_sinc(ratio, 1.0, &parameters, chunk, 1, FixedAsync::Input).unwrap())
    } else {
        Box::new(Fft::<f32>::new(from, to, chunk, 1, FixedSync::Input).unwrap())
    }
}

/// One pass with a fresh resampler. Returns the time it took and the samples it made.
pub fn pass(down: bool, input: &[f32], frames: usize, out: &mut [f32]) -> (f64, usize) {
    let mut resampler = new_resampler(down);
    let size = if down { 960 } else { 320 };
    let mut made = 0;
    let began = Instant::now();
    for i in 0..frames {
        let block = InterleavedSlice::new(&input[i * size..(i + 1) * size], 1, size).unwrap();
        let room = out.len() - made;
        let mut to = InterleavedSlice::new_mut(&mut out[made..], 1, room).unwrap();
        let (taken, given) = resampler.process_into_buffer(&block, &mut to, None).unwrap();
        assert_eq!(taken, size);
        made += given;
    }
    (began.elapsed().as_secs_f64(), made)
}

fn main() {
    common::run();
}
