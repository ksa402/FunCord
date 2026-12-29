//! Opens and closes the encoder mid-stream many times: stress <rounds>
use funcord_core::{capture::*, encode::*, gpu::*};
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
    unsafe { AddVectoredExceptionHandler(1, Some(on_crash)) };
    unsafe { windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED).ok()? };
    for round in 0usize..std::env::args().nth(1).unwrap().parse()? {
        let mut grab = Grabber::open(&Source::Test(2560, 1440))?;
        let gpu = grab.gpu.clone();
        let enc = Encoder::new(&gpu, Settings { size: (2560, 1440), fps: 60, bitrate: 40_000_000, force_software: false, fast: false, prompt: false }, |_| {})?;
        let ring: Vec<_> = (0..8).map(|_| gpu.texture(2560, 1440, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET).unwrap()).collect();
        let scaler = Scaler::new(&gpu, (2560, 1440), (2560, 1440), true)?;
        for n in 0..12 + round % 7 {
            grab.next(Duration::ZERO)?;
            scaler.run(grab.canvas(), 0, &ring[n % 8])?;
            enc.frame(ring[n % 8].clone(), Instant::now());
            if n % 5 == 0 { enc.bitrate(20_000_000 + (n as u32) * 1_000_000); }
            if n % 7 == 0 { enc.keyframe(); }
            std::thread::sleep(Duration::from_millis(round as u64 % 9));
        }
        drop(enc);
    }
    println!("ok");
    Ok(())
}
