// 0.16 has one type for each way of working, and takes slices for each channel.
use rubato::{
    calculate_cutoff, FftFixedIn, Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType,
    WindowFunction,
};
use std::time::Instant;

#[path = "../common.rs"]
mod common;

fn drive<R: Resampler<f32>>(mut resampler: R, size: usize, input: &[f32], frames: usize, out: &mut [f32]) -> (f64, usize) {
    let mut made = 0;
    let began = Instant::now();
    for i in 0..frames {
        let block = &input[i * size..(i + 1) * size];
        let (taken, given) = resampler.process_into_buffer(&[block], &mut [&mut out[made..]], None).unwrap();
        assert_eq!(taken, size);
        made += given;
    }
    (began.elapsed().as_secs_f64(), made)
}

/// One pass with a fresh resampler. Returns the time it took and the samples it made.
pub fn pass(down: bool, input: &[f32], frames: usize, out: &mut [f32]) -> (f64, usize) {
    let (from, to, chunk) = if down { (48000, 16000, 960) } else { (16000, 48000, 320) };
    if std::env::var("RUBATO").as_deref() == Ok("sinc") {
        // The values that later versions take by default.
        let window = WindowFunction::BlackmanHarris2;
        let parameters = SincInterpolationParameters {
            sinc_len: 256,
            f_cutoff: calculate_cutoff(256, window),
            oversampling_factor: 128,
            interpolation: SincInterpolationType::Cubic,
            window,
        };
        let resampler = SincFixedIn::<f32>::new(to as f64 / from as f64, 1.0, parameters, chunk, 1).unwrap();
        drive(resampler, chunk, input, frames, out)
    } else {
        let resampler = FftFixedIn::<f32>::new(from, to, chunk, (chunk / 256).max(1), 1).unwrap();
        drive(resampler, chunk, input, frames, out)
    }
}

fn main() {
    common::run();
}
