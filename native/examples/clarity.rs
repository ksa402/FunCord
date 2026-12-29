//! How close the picture is to the original after compression: clarity <WxH | \\.\DISPLAYn> <mbps> [frames per bitrate-second, default 60]
//! Set QVS=0..100 to compare encoder presets. Prints brightness PSNR in dB: above 40 looks the same as the original.
use funcord_core::{capture::*, decode::Decoder, encode::*, gpu::*};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::{Direct3D11::*, Dxgi::Common::*};
fn luma(gpu: &Gpu, staging: &ID3D11Texture2D, t: &ID3D11Texture2D, slice: u32, (w, h): (u32, u32)) -> Vec<u8> {
    unsafe {
        let area = D3D11_BOX { left: 0, top: 0, front: 0, right: w, bottom: h, back: 1 };
        gpu.ctx.CopySubresourceRegion(staging, 0, 0, 0, 0, t, slice, Some(&area));
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        gpu.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut m)).unwrap();
        let out = (0..h as usize).flat_map(|y| std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize), w as usize)).copied().collect();
        gpu.ctx.Unmap(staging, 0);
        out
    }
}
fn main() -> anyhow::Result<()> {
    unsafe { windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED).ok()? };
    unsafe { windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)? };
    let a: Vec<String> = std::env::args().collect();
    let source = match a[1].split_once('x') { Some((w, h)) => Source::Test(w.parse()?, h.parse()?), None => Source::Monitor(a[1].clone()) };
    let fps = a.get(3).map_or(60, |f| f.parse().unwrap());
    let mut grab = Grabber::open(&source)?;
    let (gpu, size) = (grab.gpu.clone(), grab.size);
    let (tx, rx) = channel();
    let (g, mut dec) = (gpu.clone(), None::<Decoder>);
    let st = gpu.staging(size.0, size.1, DXGI_FORMAT_NV12)?;
    let enc = Encoder::new(&gpu, Settings { size, fps, bitrate: a[2].parse::<u32>()? * 1_000_000, force_software: false, fast: false, prompt: false }, move |f| {
        let ms = f.captured.elapsed().as_secs_f64() * 1e3;
        let mut got = None;
        dec.get_or_insert_with(|| Decoder::new(&g).unwrap()).decode(&f.data, |p| got = Some(luma(&g, &st, &p.texture, p.slice, size))).unwrap();
        let _ = tx.send((got, f.data.len(), ms));
    })?;
    let own = gpu.staging(size.0, size.1, DXGI_FORMAT_NV12)?;
    let target = gpu.texture(size.0, size.1, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET)?;
    let scaler = Scaler::new(&gpu, size, size, true)?;
    let (mut psnr, mut bytes, mut times) = (vec![], 0, vec![]);
    for n in 0..150 {
        grab.next(Duration::from_millis(15))?;
        scaler.run(grab.canvas(), 0, &target)?;
        let original = luma(&gpu, &own, &target, 0, size);
        enc.frame(target.clone(), Instant::now());
        let (got, len, ms) = rx.recv_timeout(Duration::from_secs(3))?;
        let Some(got) = got else { continue };
        if n >= 30 {
            let sum: u64 = original.iter().zip(&got).map(|(a, b)| (*a as i64 - *b as i64).pow(2) as u64).sum();
            psnr.push(10.0 * (65025.0 / (sum as f64 / original.len() as f64).max(1e-3)).log10());
            bytes += len;
            times.push(ms);
        }
    }
    for v in [&mut psnr, &mut times] { v.sort_by(f64::total_cmp) }
    let n = psnr.len();
    println!("CLARITY {}x{} qvs {}: psnr dB median {:.2} worst {:.2} | {:.1} Mbps | encode ms {:.1}", size.0, size.1, std::env::var("QVS").unwrap_or("default".into()), psnr[n / 2], psnr[0], bytes as f64 * 8.0 / n as f64 * fps as f64 / 1e6, times[n / 2]);
    Ok(())
}
