//! sound tone <hz> <seconds> : a nearly inaudible tone.   sound hear <seconds> : what a share would carry, per tone.
use funcord_core::{apps::Apps, audio};
use std::time::{Duration, Instant};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::*;
fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().collect();
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    if a[1] == "tone" {
        let (hz, end) = (a[2].parse::<f32>()?, Instant::now() + Duration::from_secs(a[3].parse()?));
        let client = audio::open(0, 100)?;
        unsafe {
            let w: IAudioRenderClient = client.GetService()?;
            let size = client.GetBufferSize()?;
            client.Start()?;
            let mut n = 0u64;
            while Instant::now() < end {
                let free = size - client.GetCurrentPadding()?;
                let p = w.GetBuffer(free)? as *mut f32;
                for i in 0..free as usize {
                    let v = ((n % 48000) as f32 * hz * std::f32::consts::TAU / 48000.0).sin() * 0.002;
                    (*p.add(i * 2), *p.add(i * 2 + 1)) = (v, v);
                    n += 1;
                }
                w.ReleaseBuffer(free, 0)?;
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        return Ok(());
    }
    let start = Instant::now();
    let mut apps = Apps::new(start, true, true)?;
    let (mut at, mut all, mut block) = (0u64, vec![], [0f32; 960]);
    while start.elapsed() < Duration::from_secs(a[2].parse()?) {
        while apps.next(at, &mut block) {
            all.extend(block.iter().step_by(2).copied());
            at += 480;
        }
        std::thread::sleep(Duration::from_millis(4));
    }
    let tail = &all[all.len() - 48000 * 2..];
    for hz in [440.0f32, 880.0, 1320.0] {
        let (mut s, mut c) = (0f32, 0f32);
        for (i, v) in tail.iter().enumerate() {
            let t = (i % 48000) as f32 * hz * std::f32::consts::TAU / 48000.0;
            (s, c) = (s + v * t.sin(), c + v * t.cos());
        }
        println!("{hz} Hz: {:.5}", (s * s + c * c).sqrt() * 2.0 / tail.len() as f32);
    }
    Ok(())
}
