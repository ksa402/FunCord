//! Captures the sound of each program separately and mixes it, leaving out the ones that must not be shared:
//! voice programs (friends would hear themselves) and FunCord itself.
use anyhow::{Context, Result, bail};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::StructuredStorage::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::*;
use windows::Win32::System::Variant::VT_BLOB;
use windows::core::{IUnknown, Interface, Ref, implement};

/// Programs people talk through, without ".exe".
const VOICE: [&str; 9] = ["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "teamspeak3", "ts3client_win64", "teamspeak"];

struct Process {
    parent: u32,
    name: String,
}

fn processes() -> HashMap<u32, Process> {
    let mut all = HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return all };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut e).is_ok();
        while more {
            let name = crate::capture::wide(&e.szExeFile).to_lowercase();
            all.insert(e.th32ProcessID, Process { parent: e.th32ParentProcessID, name: name.trim_end_matches(".exe").into() });
            more = Process32NextW(snapshot, &mut e).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    all
}

fn born(pid: u32) -> Option<u64> {
    unsafe {
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let (mut c, mut a, mut b, mut d) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        let ok = GetProcessTimes(p, &mut c, &mut a, &mut b, &mut d).is_ok();
        let _ = CloseHandle(p);
        ok.then_some((c.dwHighDateTime as u64) << 32 | c.dwLowDateTime as u64)
    }
}

/// Parent, grandparent... Windows reuses numbers, so a "parent" younger than its child is a stranger.
fn ancestors(pid: u32, all: &HashMap<u32, Process>, born: &impl Fn(u32) -> Option<u64>) -> Vec<u32> {
    let (mut line, mut at) = (vec![], pid);
    while let Some(p) = all.get(&at).map(|p| p.parent).filter(|p| *p != 0 && all.contains_key(p)) {
        if line.contains(&p) || p == pid || matches!((born(p), born(at)), (Some(a), Some(b)) if a > b) {
            break;
        }
        line.push(p);
        at = p;
    }
    line
}

/// This process and everything it started, such as the page's processes.
pub fn family() -> Vec<u32> {
    let (all, us) = (processes(), std::process::id());
    all.keys().copied().filter(|p| *p == us || ancestors(*p, &all, &born).contains(&us)).collect()
}

/// Which programs to capture. Capturing one includes everything it started, so none may be the ancestor of
/// one that is left out, and none may be counted twice.
fn choose(sounding: &[u32], all: &HashMap<u32, Process>, us: Option<u32>, no_voice: bool, born: impl Fn(u32) -> Option<u64>) -> HashSet<u32> {
    let lines: HashMap<u32, Vec<u32>> = sounding.iter().map(|p| (*p, ancestors(*p, all, &born))).collect();
    let out = |p: u32| {
        (no_voice && all.get(&p).is_some_and(|x| VOICE.contains(&x.name.as_str()))) || us.is_some_and(|us| p == us || lines[&p].contains(&us))
    };
    let above_out: HashSet<u32> = sounding.iter().filter(|p| out(**p)).flat_map(|p| lines[p].iter().copied()).collect();
    let good: HashSet<u32> = sounding.iter().copied().filter(|p| *p != 0 && !out(*p) && !above_out.contains(p)).collect();
    good.iter().copied().filter(|p| !lines[p].iter().any(|a| good.contains(a))).collect()
}

/// Every process that has something open to play sound with, on any device.
fn sounding() -> Result<Vec<u32>> {
    let mut list = vec![];
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let devices = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for i in 0..devices.GetCount()? {
            let Ok(manager) = devices.Item(i).and_then(|d| d.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)) else { continue };
            let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
            for j in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(s) = sessions.GetSession(j).and_then(|s| s.cast::<IAudioSessionControl2>()) else { continue };
                if s.GetState().is_ok_and(|s| s != AudioSessionStateExpired)
                    && let Ok(pid) = s.GetProcessId()
                    && !list.contains(&pid)
                {
                    list.push(pid);
                }
            }
        }
    }
    Ok(list)
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Done(SyncSender<()>);
impl IActivateAudioInterfaceCompletionHandler_Impl for Done_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> windows::core::Result<()> {
        let _ = self.0.try_send(());
        Ok(())
    }
}

struct Stream {
    client: IAudioClient,
    reader: IAudioCaptureClient,
    samples: VecDeque<f32>,
    /// Position of the first sample on the shared clock.
    at: u64,
}

impl Stream {
    fn open(pid: u32) -> Result<Stream> {
        unsafe {
            let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                    ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                        TargetProcessId: pid,
                        ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
                    },
                },
            };
            // Points at `params`, so it must not be freed as an ordinary variant would be.
            let mut variant = std::mem::ManuallyDrop::new(PROPVARIANT::default());
            let v = &mut *variant.Anonymous.Anonymous;
            v.vt = VT_BLOB;
            v.Anonymous.blob = BLOB { cbSize: size_of_val(&params) as u32, pBlobData: &mut params as *mut _ as *mut u8 };
            let (tx, rx) = sync_channel(1);
            let done: IActivateAudioInterfaceCompletionHandler = Done(tx).into();
            let operation = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&*variant), &done)?;
            rx.recv_timeout(Duration::from_secs(2)).context("no answer")?;
            let (mut result, mut unknown) = (Default::default(), None::<IUnknown>);
            operation.GetActivateResult(&mut result, &mut unknown)?;
            result.ok()?;
            let client: IAudioClient = unknown.context("nothing activated")?.cast()?;
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2_000_000, 0, &crate::audio::format() as *const _ as *const WAVEFORMATEX, None)?;
            let reader = client.GetService()?;
            client.Start()?;
            Ok(Stream { client, reader, samples: VecDeque::new(), at: 0 })
        }
    }

    fn read(&mut self, clock: &Clock) -> Result<()> {
        unsafe {
            while self.reader.GetNextPacketSize()? > 0 {
                let (mut p, mut frames, mut flags, mut when) = (std::ptr::null_mut(), 0, 0, 0u64);
                self.reader.GetBuffer(&mut p, &mut frames, &mut flags, None, Some(&mut when))?;
                let known = when != 0 && flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0;
                let at = if known { clock.position(when) } else { clock.now().saturating_sub(frames as u64) };
                let end = self.at + self.samples.len() as u64 / 2;
                // Timestamps waver a little; only a real jump moves the sound.
                if self.samples.is_empty() || at.abs_diff(end) > 960 {
                    if !self.samples.is_empty() && at > end && at - end < 48000 {
                        self.samples.extend(std::iter::repeat_n(0.0, (at - end) as usize * 2));
                    } else {
                        self.samples.clear();
                        self.at = at;
                    }
                }
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    self.samples.extend(std::iter::repeat_n(0.0, frames as usize * 2));
                } else {
                    self.samples.extend(std::slice::from_raw_parts(p as *const f32, frames as usize * 2));
                }
                self.reader.ReleaseBuffer(frames)?;
            }
        }
        Ok(())
    }

    /// Adds this program's part of `out`, which starts at `from`.
    fn mix(&mut self, from: u64, out: &mut [f32]) {
        let old = (from.saturating_sub(self.at) as usize * 2).min(self.samples.len());
        self.samples.drain(..old);
        self.at += old as u64 / 2;
        let skip = self.at.saturating_sub(from) as usize * 2;
        if skip < out.len() {
            let n = (out.len() - skip).min(self.samples.len());
            out[skip..skip + n].iter_mut().zip(self.samples.drain(..n)).for_each(|(o, s)| *o += s);
            self.at += n as u64 / 2;
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

/// Turns the system's timestamps into sample positions since `start`.
struct Clock {
    start: Instant,
    zero: u64, // 100 ns units
}

impl Clock {
    fn new(start: Instant) -> Clock {
        let (mut now, mut per_second) = (0i64, 0i64);
        unsafe {
            let _ = QueryPerformanceCounter(&mut now);
            let _ = QueryPerformanceFrequency(&mut per_second);
        }
        let now = (now as i128 * 10_000_000 / per_second.max(1) as i128) as u64;
        Clock { start, zero: now.saturating_sub(start.elapsed().as_nanos() as u64 / 100) }
    }
    fn position(&self, when: u64) -> u64 {
        when.saturating_sub(self.zero) * 48 / 10_000
    }
    fn now(&self) -> u64 {
        self.start.elapsed().as_micros() as u64 * 48 / 1000
    }
}

pub struct Apps {
    clock: Clock,
    streams: HashMap<u32, Stream>,
    broken: HashMap<u32, Instant>,
    looked: Option<Instant>,
    not_us: bool,
    no_voice: bool,
}

/// Programs deliver their sound a little late and not all at once.
const SETTLE: u64 = 48 * 60;

impl Apps {
    /// Fails on Windows versions that cannot tell programs apart (before Windows 10 2004).
    pub fn new(start: Instant, not_us: bool, no_voice: bool) -> Result<Apps> {
        #[cfg(feature = "testing")]
        if std::env::var("NO_APPS").is_ok() {
            bail!("turned off for a test");
        }
        if let Err(e) = Stream::open(unsafe { GetCurrentProcessId() }) {
            bail!("programs cannot be told apart: {e:#}");
        }
        Ok(Apps { clock: Clock::new(start), streams: HashMap::new(), broken: HashMap::new(), looked: None, not_us, no_voice })
    }

    fn look(&mut self) {
        if self.looked.is_some_and(|t| t.elapsed() < Duration::from_millis(300)) {
            return;
        }
        self.looked = Some(Instant::now());
        let Ok(sounding) = sounding() else { return };
        let us = self.not_us.then(|| unsafe { GetCurrentProcessId() });
        let wanted = choose(&sounding, &processes(), us, self.no_voice, born);
        self.streams.retain(|p, _| wanted.contains(p));
        self.broken.retain(|p, t| wanted.contains(p) && t.elapsed() < Duration::from_secs(5));
        for p in wanted {
            if !self.streams.contains_key(&p) && !self.broken.contains_key(&p) {
                match Stream::open(p) {
                    Ok(s) => drop(self.streams.insert(p, s)),
                    Err(_) => drop(self.broken.insert(p, Instant::now())),
                }
            }
        }
    }

    /// Fills `out` with the next sound after `from`. False until it is complete.
    pub fn next(&mut self, from: u64, out: &mut [f32]) -> bool {
        self.look();
        let clock = &self.clock;
        self.streams.retain(|_, s| s.read(clock).is_ok());
        if self.clock.now() < from + out.len() as u64 / 2 + SETTLE {
            return false;
        }
        out.fill(0.0);
        self.streams.values_mut().for_each(|s| s.mix(from, out));
        out.iter_mut().for_each(|s| *s = s.clamp(-1.0, 1.0));
        true
    }
}

#[cfg(test)]
mod test {
    use super::*;
    fn table(list: &[(u32, u32, &str)]) -> HashMap<u32, Process> {
        list.iter().map(|(p, parent, n)| (*p, Process { parent: *parent, name: n.to_string() })).collect()
    }
    #[test]
    fn leaves_out_voice_and_us() {
        let all = table(&[
            (1, 0, "explorer"), (10, 1, "discord"), (11, 10, "discord"), (12, 10, "game-from-discord"),
            (20, 1, "funcord"), (21, 20, "msedgewebview2"), (30, 1, "chrome"), (31, 30, "chrome"), (40, 1, "steam"), (41, 40, "game"),
        ]);
        let pick = |s: &[u32], us, voice| { let mut v: Vec<u32> = choose(s, &all, us, voice, |_| None).into_iter().collect(); v.sort(); v };
        assert_eq!(pick(&[0, 11, 12, 21, 31, 41], Some(20), true), [12, 31, 41]);
        assert_eq!(pick(&[11, 21, 31], Some(20), false), [11, 31]);
        // Explorer started everything: capturing it would bring Discord back in.
        assert_eq!(pick(&[1, 11, 31], None, true), [31]);
        assert_eq!(pick(&[40, 41, 30, 31], None, true), [30, 40]);
        // A reused number is no parent.
        assert_eq!(choose(&[40, 41], &all, None, true, |p| Some(if p == 40 { 9 } else { 5 })).len(), 2);
    }
    #[test]
    fn hears_programs() {
        unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); }
        assert!(Stream::open(std::process::id()).is_ok());
    }
}
