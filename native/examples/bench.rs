//! Capture -> scale -> encode -> decode on this machine. bench <WxH | \\.\DISPLAYn> <out WxH> <mbps> [sw]
use funcord_core::{capture::*, decode::Decoder, encode::*, gpu::Scaler};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Graphics::{Direct3D11::*, Dxgi::Common::*};
fn size(s: &str) -> (u32, u32) {
    let (a, b) = s.split_once('x').unwrap();
    (a.parse().unwrap(), b.parse().unwrap())
}
fn pct(v: &mut [f64], p: f64) -> f64 {
    v.sort_by(f64::total_cmp);
    if v.is_empty() { 0.0 } else { v[((v.len() - 1) as f64 * p) as usize] }
}
fn main() -> anyhow::Result<()> {
    unsafe { windows::Win32::Media::timeBeginPeriod(1) };
    unsafe { windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)? };
    unsafe { windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED).ok()? };
    let a: Vec<String> = std::env::args().collect();
    let fps: u32 = std::env::var("FPS").ok().and_then(|f| f.parse().ok()).unwrap_or(60);
    let source = if a[1].starts_with('\\') { Source::Monitor(a[1].clone()) } else { let s = size(&a[1]); Source::Test(s.0, s.1) };
    let mut grab = Grabber::open(&source)?;
    let out = size(&a[2]);
    let gpu = grab.gpu.clone();
    let s = Settings { size: out, fps, bitrate: a[3].parse::<u32>()? * 1_000_000, force_software: a.len() > 4, fast: false, prompt: false };
    let stats = Arc::new(Mutex::new((vec![], vec![], 0usize, 0usize)));
    let (st, g2) = (stats.clone(), gpu.clone());
    let mut dec: Option<Decoder> = None;
    let enc = Encoder::new(&gpu, s, move |f| {
        let done = Instant::now();
        let d = dec.get_or_insert_with(|| Decoder::new(&g2).unwrap());
        let mut shown = 0; let idx = st.lock().unwrap().0.len();
        d.decode(&f.data, |p| { shown += 1; assert_eq!(p.size, out); }).unwrap();
        if shown != 1 && idx < 40 { print!("[{idx}:{shown}] "); }
        let mut s = st.lock().unwrap();
        s.0.push((done - f.captured).as_secs_f64() * 1e3);
        s.1.push(done.elapsed().as_secs_f64() * 1e3);
        s.2 += f.data.len();
        s.3 += shown;
        if f.key { println!("keyframe {} bytes sps={}", f.data.len(), has_sps(&f.data)); }
    })?;
    println!("{:?} -> {:?} via {} hw={}", grab.size, out, enc.name, enc.hardware);
    let ring: Vec<_> = (0..8).map(|_| gpu.texture(out.0, out.1, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET).unwrap()).collect();
    let mut scaler = Scaler::new(&gpu, grab.size, out, true)?;
    let (mut pace, start, mut n, mut new) = (Pace::new(fps), Instant::now(), 0usize, 0);
    while start.elapsed() < Duration::from_secs(5) {
        pace.wait();
        if let Grab::New = grab.next(Duration::from_millis(15))? { new += 1; }
        let at = Instant::now();
        if scaler.input != grab.size { scaler = Scaler::new(&gpu, grab.size, out, true)?; }
        scaler.run(grab.canvas(), 0, &ring[n % 8])?;
        enc.frame(ring[n % 8].clone(), at);
        n += 1;
        if n == 100 { enc.keyframe(); }
    }
    let secs = start.elapsed().as_secs_f64();
    drop(enc);
    let mut s = stats.lock().unwrap();
    let count = s.0.len() as f64;
    println!("captured {:.1} (changed {:.1}) encoded {:.1} decoded {:.1} fps, {:.1} Mbps, encode ms p50 {:.1} p95 {:.1}, decode ms p50 {:.1}",
        n as f64 / secs, new as f64 / secs, count / secs, s.3 as f64 / secs, s.2 as f64 * 8.0 / secs / 1e6, pct(&mut s.0.clone(), 0.5), pct(&mut s.0, 0.95), pct(&mut s.1, 0.5));
    Ok(())
}
