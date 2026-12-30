//! Keeps calls and shared screens smooth while a game takes everything the computer has: Windows gives the short
//! work of FunCord its turn first. Only while in a call or sharing; otherwise it is a program like any other.
//! The page (voice, camera, drawing) runs in processes of WebView2, so those are raised together with this one.
use std::collections::HashSet;
use std::time::Duration;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Threading::*;
use windows::core::w;

#[link(name = "gdi32")]
unsafe extern "system" {
    fn D3DKMTSetProcessSchedulingPriorityClass(process: HANDLE, class: i32) -> i32;
}
const GPU: [i32; 3] = [2, 3, 4]; // normal, above normal, high

/// Windows' own service for sound that must not break up: the calling thread comes before every ordinary program.
pub fn sound_thread() {
    let mut task = 0;
    if unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task) }.is_err() {
        let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) };
    }
}

/// One process first, or as usual again. False: it is not ours to change, or gone.
fn set(pid: u32, first: bool) -> bool {
    unsafe {
        let Ok(p) = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let class = if first { ABOVE_NORMAL_PRIORITY_CLASS } else { NORMAL_PRIORITY_CLASS };
        // WebView2 lowers its own processes when its window is covered, so this is looked at again and again.
        let ok = GetPriorityClass(p) == class.0 || SetPriorityClass(p, class).is_ok();
        // Neither saving power at the cost of speed, nor coarse timers, for a window behind a game.
        let what = PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        let mut power = PROCESS_POWER_THROTTLING_STATE { Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION, ControlMask: if first { what } else { 0 }, StateMask: 0 };
        let size = size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32;
        if SetProcessInformation(p, ProcessPowerThrottling, (&raw const power).cast(), size).is_err() && first {
            power.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED; // Windows 10 knows only this one
            let _ = SetProcessInformation(p, ProcessPowerThrottling, (&raw const power).cast(), size);
        }
        // The graphics card: as high as Windows allows without administrator rights.
        if !first || D3DKMTSetProcessSchedulingPriorityClass(p, GPU[2]) < 0 {
            let _ = D3DKMTSetProcessSchedulingPriorityClass(p, GPU[first as usize]);
        }
        let _ = CloseHandle(p);
        ok
    }
}

/// Watches from a thread of its own whether FunCord is `busy`, for as long as the program runs.
pub fn keep(busy: impl Fn() -> bool + Send + 'static) {
    let _ = std::thread::Builder::new().name("pace".into()).spawn(move || {
        let mut raised = HashSet::new();
        loop {
            if busy() {
                let now: HashSet<u32> = crate::apps::family().into_iter().filter(|p| set(*p, true)).collect();
                if raised.is_empty() {
                    crate::log::line(&format!("busy: {} processes come first", now.len()));
                }
                raised = now;
            } else if !raised.is_empty() {
                let ours: HashSet<u32> = crate::apps::family().into_iter().collect(); // a number may be another program's by now
                raised.drain().filter(|p| ours.contains(p)).for_each(|p| { set(p, false); });
            }
            std::thread::sleep(Duration::from_secs(if raised.is_empty() { 1 } else { 4 }));
        }
    });
}

#[cfg(test)]
mod test {
    use super::*;
    use std::time::Instant;

    #[test]
    fn raises_and_lowers() {
        let mut child = std::process::Command::new("ping").args(["-n", "20", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        let class = |pid| unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).unwrap();
            let c = GetPriorityClass(p);
            let _ = CloseHandle(p);
            c
        };
        assert!(crate::apps::family().contains(&child.id()) && crate::apps::family().contains(&std::process::id()));
        assert!(set(child.id(), true) && class(child.id()) == ABOVE_NORMAL_PRIORITY_CLASS.0);
        assert!(set(child.id(), false) && class(child.id()) == NORMAL_PRIORITY_CLASS.0);
        let _ = child.kill();
        let _ = child.wait();
    }

    /// Takes all of the computer for some seconds, so only on GitHub: cargo test busy -- --ignored
    #[test]
    #[ignore]
    fn on_time_on_a_busy_computer() {
        if std::env::var("HOG").is_ok() {
            let end = Instant::now() + Duration::from_secs(14);
            let all: Vec<_> = (0..std::thread::available_parallelism().unwrap().get() * 3).map(|_| std::thread::spawn(move || while Instant::now() < end { std::hint::spin_loop() })).collect();
            return all.into_iter().for_each(|t| t.join().unwrap());
        }
        unsafe { windows::Win32::Media::timeBeginPeriod(1) };
        // How late the worst 1 % of the wake-ups are, in ms: what is heard as crackling and seen as a stutter.
        let late = || {
            let mut all: Vec<f64> = (0..500).map(|_| { let t = Instant::now(); std::thread::sleep(Duration::from_millis(5)); t.elapsed().as_secs_f64() * 1000.0 - 5.0 }).collect();
            all.sort_by(f64::total_cmp);
            all[494]
        };
        let mut hog = std::process::Command::new(std::env::current_exe().unwrap()).args(["on_time_on_a_busy_computer", "--ignored"]).env("HOG", "1").spawn().unwrap();
        std::thread::sleep(Duration::from_secs(1));
        let before = late();
        assert!(set(std::process::id(), true));
        let after = late();
        let sound = std::thread::spawn(move || { sound_thread(); late() }).join().unwrap();
        set(std::process::id(), false);
        let _ = hog.kill();
        let _ = hog.wait();
        println!("late by, in ms: as usual {before:.1}, first {after:.1}, sound {sound:.1}");
        assert!(after < 6.0 && sound < 6.0, "{before} {after} {sound}");
    }
}
