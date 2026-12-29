//! A small file that tells what went wrong in a real session. Numbers and events only: no codes, names or addresses.
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

static PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
static OUT: Mutex<Option<File>> = Mutex::new(None);

/// Starts writing to `path`; the previous session's file is kept next to it.
pub fn open(path: PathBuf) {
    let _ = std::fs::rename(&path, path.with_extension("old.txt"));
    *OUT.lock().unwrap() = File::create(&path).ok();
    *PATH.lock().unwrap() = Some(path);
}

/// Which Windows and which graphics cards: most trouble depends on them.
pub fn system() {
    unsafe {
        let mut v = windows::Win32::System::SystemInformation::OSVERSIONINFOW { dwOSVersionInfoSize: size_of::<windows::Win32::System::SystemInformation::OSVERSIONINFOW>() as u32, ..Default::default() };
        let _ = windows::Wdk::System::SystemServices::RtlGetVersion(&mut v);
        line(&format!("windows build {}", v.dwBuildNumber));
        let Ok(f) = crate::gpu::factory() else { return };
        for i in 0.. {
            let Ok(a) = f.EnumAdapters1(i) else { break };
            let screens = (0..).take_while(|o| a.EnumOutputs(*o).is_ok()).count();
            if let Ok(d) = a.GetDesc1() {
                line(&format!("graphics: {} ({screens} screens)", crate::capture::wide(&d.Description)));
            }
        }
    }
}

/// This session's log, for the user to send to whoever helps them.
pub fn text() -> String {
    let path = PATH.lock().unwrap().clone();
    let all = path.and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let mut from = all.len().saturating_sub(30_000);
    while !all.is_char_boundary(from) {
        from += 1;
    }
    all[from..].into()
}

pub fn line(text: &str) {
    #[cfg(feature = "testing")]
    if std::env::var("LOG").is_ok() {
        println!("LOG {text}");
    }
    let mut out = OUT.lock().unwrap();
    if let Some(f) = out.as_mut() {
        let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
        let _ = writeln!(f, "{:02}:{:02}:{:02}.{:03} {text}", now.wHour, now.wMinute, now.wSecond, now.wMilliseconds);
        // Several hours of use; enough to look into any problem.
        if f.metadata().is_ok_and(|m| m.len() > 4 << 20) {
            *out = None;
        }
    }
}
