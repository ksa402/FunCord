//! Headless ends for measurements, talking through the real server.
//!   peer host <WxH | \\.\DISPLAYn> <code> <token> <seconds> [audio]
//!   peer view <code> <seconds> <source width>
use funcord_core::{capture::*, gpu::*, host, secure, viewer};
use std::sync::{Arc, Mutex, atomic::AtomicU32};
use std::time::{Duration, Instant};
use windows::Win32::Graphics::{Direct3D11::*, Dxgi::Common::*};

use windows::Win32::System::{Diagnostics::Debug::*, LibraryLoader::*};
unsafe extern "system" fn on_crash(p: *mut EXCEPTION_POINTERS) -> i32 {
    unsafe {
        let r = &*(*p).ExceptionRecord;
        if r.ExceptionCode.0 as u32 == 0xC0000005 {
            let mut m = Default::default();
            let _ = GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, windows::core::PCWSTR(r.ExceptionAddress as _), &mut m);
            let mut name = [0u16; 260];
            GetModuleFileNameW(Some(m), &mut name);
            println!("CRASH in {} +{:x} thread {:?} info {:x?}\n{}", wide(&name), r.ExceptionAddress as usize - m.0 as usize, std::thread::current().name(), &r.ExceptionInformation[..2], std::backtrace::Backtrace::force_capture());
            std::process::exit(9);
        }
        0
    }
}
fn main() -> anyhow::Result<()> {
    unsafe { windows::Win32::Media::timeBeginPeriod(1) };
    unsafe { windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)? };
    unsafe { windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED).ok()? };
    unsafe { AddVectoredExceptionHandler(1, Some(on_crash)) };
    let rt = tokio::runtime::Runtime::new()?;
    let _g = rt.enter();
    let a: Vec<String> = std::env::args().collect();
    let env = |k: &str, d: u32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    if a[1] == "host" {
        let source = match a[2].split_once('x') {
            Some((w, h)) => Source::Test(w.parse()?, h.parse()?),
            None => Source::Monitor(a[2].clone()),
        };
        let slot: Arc<Mutex<Option<host::Host>>> = Default::default();
        let ui: funcord_core::Ui = Arc::new(move |e, v| {
            println!("host ui {e} {v}");
        });
        let o = host::Options {
            signal_url: std::env::var("FUNCORD_USUAL").expect("FUNCORD_USUAL=wss://address"), code: a[3].clone(), token: a[4].clone(), name: "مضيف".into(), source,
            max_size: (3840, 2160), fps: env("FPS", 60), audio: a.len() > 6, room: std::env::var("ROOM").is_ok(), no_voice: std::env::var("NO_VOICE").is_ok(), force_software: std::env::var("SOFT").is_ok(),
        };
        *slot.lock().unwrap() = Some(host::Host::start(o, ui)?);
        let mut last: std::collections::HashMap<String, (u64, u64)> = Default::default();
        for _ in 0..a[5].parse::<u64>()? {
            std::thread::sleep(Duration::from_secs(1));
            let s = slot.lock().unwrap().as_ref().unwrap().status();
            let mut line = String::new();
            for v in s["viewers"].as_array().unwrap() {
                let (b, f) = (v["bytes"].as_u64().unwrap(), v["frames"].as_u64().unwrap());
                let old = last.insert(v["id"].to_string(), (b, f)).unwrap_or((b, f));
                line += &format!(" [{}{} {}fps {:.0}M est {:.0}M]", v["name"].as_str().unwrap(), if v["lite"] == true { "*" } else { "" }, f - old.1, (b - old.0) as f64 * 8e-6, v["estimate"].as_u64().unwrap() as f64 / 1e6);
            }
            println!("host{line}");
        }
        println!("host video {}", slot.lock().unwrap().as_ref().unwrap().status()["video"]);
        *slot.lock().unwrap() = None;
        std::thread::sleep(Duration::from_millis(500));
    } else {
        let width: u32 = a[4].parse()?;
        let name = std::env::var("NAME").unwrap_or("viewer".into());
        let lat = Arc::new(Mutex::new(vec![]));
        let gaps = Arc::new(Mutex::new(vec![]));
        let (l2, g2) = (lat.clone(), gaps.clone());
        let start = Instant::now();
        let seen = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let seen2 = seen.clone();
        let mut staging = None;
        let mut last = None::<Instant>;
        let presenter: viewer::Presenter = Box::new(move |gpu, p| {
            let Some(p) = p else { last = None; return Ok(()) };
            seen.store(start.elapsed().as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
            if let Some(t) = last.replace(Instant::now()) { g2.lock().unwrap().push(t.elapsed().as_secs_f64() * 1e3); }
            let (w, h) = size_of(&p.texture);
            let mut d = D3D11_TEXTURE2D_DESC::default();
            unsafe {
                p.texture.GetDesc(&mut d);
                if staging.as_ref().is_none_or(|s| size_of(s) != (w, h)) { staging = Some(gpu.staging(w, h, DXGI_FORMAT_NV12)?); }
                let s = staging.as_ref().unwrap();
                gpu.ctx.CopySubresourceRegion(s, 0, 0, 0, 0, &p.texture, p.slice, None);
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                gpu.ctx.Map(s, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
                let k = p.size.0 as f64 / width as f64;
                let row = (m.pData as *const u8).add((20.0 * k) as usize * m.RowPitch as usize);
                let t = (0..24).fold(0u32, |t, i| t | (((*row.add(((i as f64 * 40.0 + 20.0) * k) as usize) > 125) as u32) << i));
                gpu.ctx.Unmap(s, 0);
                let ms = stamp_now().wrapping_sub(t) & 0xff_ffff;
                if ms < 5000 { l2.lock().unwrap().push(ms as f64) }
            }
            Ok(())
        });
        let n2 = name.clone();
        let ui: funcord_core::Ui = Arc::new(move |e, v| println!("{n2} {:.1}s ui {e} {v}", start.elapsed().as_secs_f64()));
        let o = viewer::Options { signal_url: std::env::var("FUNCORD_USUAL").expect("FUNCORD_USUAL=wss://address"), code: a[2].clone(), name: name.clone(), device: secure::random_hex(), volume: Arc::new(AtomicU32::new(0)), fast: std::env::var("FAST").is_ok() };
        let v = viewer::Viewer::start(o, ui, presenter)?;
        let secs: u64 = a[3].parse()?;
        std::thread::sleep(Duration::from_secs(secs / 2));
        lat.lock().unwrap().clear(); gaps.lock().unwrap().clear();
        let (x, t) = (v.status(), Instant::now());
        std::thread::sleep(Duration::from_secs(secs - secs / 2));
        let (y, d) = (v.status(), t.elapsed().as_secs_f64());
        let q = |v: &Mutex<Vec<f64>>, p: f64| { let mut v = v.lock().unwrap().clone(); v.sort_by(f64::total_cmp); if v.is_empty() { -1.0 } else { v[((v.len() - 1) as f64 * p) as usize] } };
        let diff = |k: &str| y[k].as_f64().unwrap() - x[k].as_f64().unwrap();
        println!("RESULT {name}: {}x{} {:.1} fps {:.1} Mbps | screen-to-screen ms p50 {:.0} p95 {:.0} p99 {:.0} | frame gap ms p50 {:.1} p99 {:.1} max {:.0} | rtt {:.1} cushion {:.1} stuck {} breaks {} sound/s {:.0} lost {}",
            y["width"], y["height"], diff("frames") / d, diff("bytes") * 8e-6 / d, q(&lat, 0.5), q(&lat, 0.95), q(&lat, 0.99), q(&gaps, 0.5), q(&gaps, 0.99), q(&gaps, 1.0), y["rtt"].as_f64().unwrap(), y["cushion"].as_f64().unwrap(), if start.elapsed().as_millis() as u64 > seen2.load(std::sync::atomic::Ordering::Relaxed) + 1500 { "YES" } else { "no" }, y["breaks"], diff("sound") / d, y["soundLost"]);
        drop(v);
        std::thread::sleep(Duration::from_millis(300));
    }
    Ok(())
}
