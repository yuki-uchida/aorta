//! rubato behind the command line of the other contestants: `rubato WORK INPUT [OUTPUT]`.
//! RUBATO is fft (its resampler for a fixed ratio, the default) or sinc (its windowed sinc, default settings).
//! Making and calling the resampler is in `main.rs` of each version; this is what all of them share.
use crate::pass;
use std::time::Instant;

const FRAMES: usize = 250;
const MIN_ROUNDS: usize = 30;
const RUN_SECONDS: f64 = 1.5;

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let down = match args[1].as_str() {
        "resample_down" => true,
        "resample_up" => false,
        work => panic!("unknown work {work}"),
    };
    let input: Vec<f32> = std::fs::read(&args[2]).unwrap().chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    let mut frames = input.len() / if down { 960 } else { 320 };
    let mut out = vec![0.0f32; frames * 960 + 8192];
    if let Some(path) = args.get(3) {
        let (_, made) = pass(down, &input, frames, &mut out);
        let bytes: Vec<u8> = out[..made].iter().flat_map(|x| x.to_le_bytes()).collect();
        std::fs::write(path, bytes).unwrap();
        return;
    }
    frames = frames.min(FRAMES);
    let mut times = Vec::new();
    let mut made = 0;
    let began = Instant::now();
    while times.len() < MIN_ROUNDS || began.elapsed().as_secs_f64() < RUN_SECONDS {
        let (spent, count) = pass(down, &input, frames, &mut out);
        times.push(spent);
        made = count;
    }
    times.sort_by(f64::total_cmp);
    let per = 1e6 / frames as f64;
    println!(
        "{{\"frames\":{frames},\"rounds\":{},\"min_us\":{:.4},\"median_us\":{:.4},\"made\":{made}}}",
        times.len(), times[0] * per, times[times.len() / 2] * per
    );
}
