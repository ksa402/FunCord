//! Computer sound: WASAPI loopback -> Opus -> WASAPI playback. 48 kHz stereo throughout.
use crate::viewer::Stats;
use anyhow::Result;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use unsafe_libopus::*;
use windows::Win32::Media::Audio::*;
use windows::Win32::Media::KernelStreaming::WAVE_FORMAT_EXTENSIBLE;
use windows::Win32::Media::Multimedia::KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::System::Com::*;

const FRAME: usize = 480; // 10 ms
const MAX_FRAME: usize = 5760; // longest Opus packet

pub(crate) fn format() -> WAVEFORMATEXTENSIBLE {
    WAVEFORMATEXTENSIBLE {
        Format: WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_EXTENSIBLE as u16,
            nChannels: 2,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 48000 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 22,
        },
        Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: 32 },
        dwChannelMask: 3,
        SubFormat: KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
    }
}

/// The chosen speaker by its Windows name, and how often that changed. Only for listening: what is shared is always
/// the sound of the default one.
static SPEAKER: Mutex<String> = Mutex::new(String::new());
static CHOSEN: AtomicU32 = AtomicU32::new(0);

pub fn set_speaker(name: &str) {
    let mut now = SPEAKER.lock().unwrap();
    if *now != name {
        *now = name.to_string();
        CHOSEN.fetch_add(1, Ordering::Relaxed);
    }
}

unsafe fn speaker(devices: &IMMDeviceEnumerator, name: &str) -> Option<IMMDevice> {
    unsafe {
        let all = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).ok()?;
        (0..all.GetCount().ok()?).filter_map(|i| all.Item(i).ok()).find(|d| {
            let label = d.OpenPropertyStore(STGM_READ).and_then(|s| s.GetValue(&PKEY_Device_FriendlyName)).map(|v| v.to_string()).unwrap_or_default();
            !label.is_empty() && name.starts_with(&label) // the page may add the maker's number at the end
        })
    }
}

pub fn open(extra: u32, buffer_ms: i64) -> Result<IAudioClient> {
    unsafe { open_on(None, extra, buffer_ms) }
}

unsafe fn open_on(name: Option<&str>, extra: u32, buffer_ms: i64) -> Result<IAudioClient> {
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = match name.filter(|n| !n.is_empty()).and_then(|n| speaker(&devices, n)) {
            Some(d) => d,
            None => devices.GetDefaultAudioEndpoint(eRender, eConsole)?,
        };
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let flags = extra | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, buffer_ms * 10_000, 0, &format() as *const _ as *const WAVEFORMATEX, None)?;
        Ok(client)
    }
}

#[derive(Clone, Copy)]
pub struct Mode {
    /// Leave out Discord and the like.
    pub no_voice: bool,
    /// Leave out FunCord itself: in a room it plays the others' voices and screens.
    pub not_us: bool,
}

/// Calls `sink(packet, position in samples)` until `stop`. Follows the default device when it changes.
pub fn capture(stop: Arc<AtomicBool>, mode: Mode, ui: crate::Ui, mut sink: impl FnMut(Arc<[u8]>, u64)) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        crate::pace::sound_thread();
        let mut error = 0;
        let encoder = opus_encoder_create(48000, 2, OPUS_APPLICATION_AUDIO, &mut error);
        if encoder.is_null() {
            return;
        }
        opus_encoder_ctl!(encoder, OPUS_SET_BITRATE_REQUEST, 192_000);
        let start = Instant::now();
        let mut position = 0u64;
        if mode.no_voice || mode.not_us {
            match crate::apps::Apps::new(start, mode.not_us, mode.no_voice) {
                Ok(apps) => {
                    capture_apps(&stop, apps, encoder, &mut sink);
                    return opus_encoder_destroy(encoder);
                }
                Err(e) => {
                    crate::log::line(&format!("sound: {e:#}"));
                    ui("sound-limited", serde_json::json!(mode.not_us));
                    if mode.not_us {
                        // Better no sound than everyone hearing themselves.
                        return opus_encoder_destroy(encoder);
                    }
                }
            }
        }
        while !stop.load(Ordering::Relaxed) {
            let _ = capture_device(&stop, encoder, start, &mut position, &mut sink);
            std::thread::sleep(Duration::from_millis(300));
        }
        opus_encoder_destroy(encoder);
    }
}

unsafe fn capture_apps(stop: &AtomicBool, mut apps: crate::apps::Apps, encoder: *mut OpusEncoder, sink: &mut impl FnMut(Arc<[u8]>, u64)) {
    let (mut position, mut quiet) = (0u64, 0);
    let mut pcm = [0f32; FRAME * 2];
    let mut packet = [0u8; 1500];
    while !stop.load(Ordering::Relaxed) {
        while apps.next(position, &mut pcm) {
            quiet = if pcm.iter().all(|s| *s == 0.0) { quiet + 1 } else { 0 };
            // Longer silence is not sent at all.
            if quiet < 50 {
                let n = unsafe { opus_encode_float(encoder, pcm.as_ptr(), FRAME as i32, packet.as_mut_ptr(), packet.len() as i32) };
                if n > 0 {
                    sink(packet[..n as usize].into(), position);
                }
            }
            position += FRAME as u64;
        }
        std::thread::sleep(Duration::from_millis(4));
    }
}

unsafe fn capture_device(
    stop: &AtomicBool,
    encoder: *mut OpusEncoder,
    start: Instant,
    position: &mut u64,
    sink: &mut impl FnMut(Arc<[u8]>, u64),
) -> Result<()> {
    unsafe {
        let client = open(AUDCLNT_STREAMFLAGS_LOOPBACK, 200)?;
        let reader: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        let mut pcm: Vec<f32> = Vec::with_capacity(48000);
        let mut packet = [0u8; 1500];
        while !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(4));
            while reader.GetNextPacketSize()? > 0 {
                let (mut p, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                reader.GetBuffer(&mut p, &mut frames, &mut flags, None, None)?;
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    pcm.resize(pcm.len() + frames as usize * 2, 0.0);
                } else {
                    pcm.extend_from_slice(std::slice::from_raw_parts(p as *const f32, frames as usize * 2));
                }
                reader.ReleaseBuffer(frames)?;
            }
            // Nothing arrives while the computer is silent: jump the clock over the gap.
            let now = start.elapsed().as_micros() as u64 * 48 / 1000;
            if now > *position + 4800 && pcm.len() < FRAME * 4 {
                *position = now;
            }
            let mut at = 0;
            while pcm.len() - at >= FRAME * 2 {
                let n = opus_encode_float(encoder, pcm[at..].as_ptr(), FRAME as i32, packet.as_mut_ptr(), packet.len() as i32);
                if n > 0 {
                    sink(packet[..n as usize].into(), *position);
                }
                *position += FRAME as u64;
                at += FRAME * 2;
            }
            pcm.drain(..at);
        }
        let _ = client.Stop();
        Ok(())
    }
}

/// Packets with their position in samples.
type Packets = Receiver<(Arc<[u8]>, u64)>;

/// Plays packets until the sender is dropped, as far behind as the picture is. `volume` is 0..=100.
pub fn play(rx: Packets, volume: Arc<AtomicU32>, stats: Arc<Stats>) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        crate::pace::sound_thread();
        let mut error = 0;
        let decoder = opus_decoder_create(48000, 2, &mut error);
        if decoder.is_null() {
            return;
        }
        while let Ok(false) | Err(_) = play_device(&rx, decoder, &volume, &stats) {
            // No device or it was unplugged: discard meanwhile, stop if the stream ended.
            if let Err(RecvTimeoutError::Disconnected) = rx.recv_timeout(Duration::from_millis(500)) {
                break;
            }
        }
        opus_decoder_destroy(decoder);
    }
}

/// Appends `pcm` (stereo) stretched to `frames`, to drift towards the wanted delay without a click.
fn stretch(pcm: &[f32], frames: usize, out: &mut VecDeque<f32>) {
    let have = pcm.len() / 2;
    if frames == have || have < 2 {
        return out.extend(pcm);
    }
    for i in 0..frames {
        let at = i as f32 * (have - 1) as f32 / (frames - 1) as f32;
        let (a, f) = ((at as usize).min(have - 2), at.fract());
        let f = if at as usize > a { 1.0 } else { f };
        for c in 0..2 {
            out.push_back(pcm[a * 2 + c] * (1.0 - f) + pcm[a * 2 + 2 + c] * f);
        }
    }
}

unsafe fn play_device(rx: &Packets, decoder: *mut OpusDecoder, volume: &AtomicU32, stats: &Stats) -> Result<bool> {
    unsafe {
        let chosen = CHOSEN.load(Ordering::Relaxed);
        let name = SPEAKER.lock().unwrap().clone();
        let client = open_on(Some(&name), 0, 60)?;
        let writer: IAudioRenderClient = client.GetService()?;
        let size = client.GetBufferSize()?;
        let mut queue: VecDeque<f32> = VecDeque::new();
        let mut pcm = vec![0f32; MAX_FRAME * 2];
        let mut filling = true;
        let mut expected: Option<u64> = None;
        let mut average = 0.0; // smoothed delay, in samples
        client.Start()?;
        loop {
            if chosen != CHOSEN.load(Ordering::Relaxed) {
                return Ok(false); // another speaker was chosen: open it
            }
            // Capture and compression put the picture about 15 ms behind the sound.
            let target = (stats.cushion_us.load(Ordering::Relaxed) as f64 / 1000.0 + 15.0).max(if stats.fast.load(Ordering::Relaxed) { 60.0 } else { 100.0 }) * 48.0;
            loop {
                match rx.try_recv() {
                    Ok((p, position)) => {
                        let gap = position.saturating_sub(expected.unwrap_or(position)) / FRAME as u64;
                        if expected.is_some_and(|e| position < e && e - position < 48000) {
                            continue; // too late, its place was already filled
                        }
                        // Longer gaps are real silence: the sender skips it.
                        if gap <= 12 {
                            for _ in 0..gap {
                                let n = opus_decode_float(decoder, std::ptr::null(), 0, pcm.as_mut_ptr(), FRAME as i32, 0);
                                queue.extend(&pcm[..n.max(0) as usize * 2]);
                                stats.sound_lost.fetch_add(1, Ordering::Relaxed);
                            }
                        }
                        let n = opus_decode_float(decoder, p.as_ptr(), p.len() as i32, pcm.as_mut_ptr(), MAX_FRAME as i32, 0);
                        if n > 0 {
                            let off = if filling { 0.0 } else { (average - target) / 48.0 };
                            let step = if off.abs() > 100.0 { 12 } else if off.abs() > 60.0 { 4 } else if off.abs() > 12.0 { 1 } else { 0 };
                            let frames = if off > 0.0 { n as usize - step } else { n as usize + step };
                            stretch(&pcm[..n as usize * 2], frames, &mut queue);
                            stats.sound.fetch_add(1, Ordering::Relaxed);
                            expected = Some(position + n as u64);
                        }
                    }
                    Err(std::sync::mpsc::TryRecvError::Empty) => break,
                    Err(_) => return Ok(true),
                }
            }
            let padding = client.GetCurrentPadding()?; // also notices an unplugged device
            let delay = queue.len() as f64 / 2.0 + padding as f64;
            if delay > target + 48.0 * 400.0 {
                queue.drain(..(((delay - target) as usize) * 2).min(queue.len()));
                average = target;
            }
            if filling && delay >= target {
                (filling, average) = (false, delay);
            }
            average += (delay - average) * 0.02;
            // The picture just stood still and now runs further behind: stop once and go on in step with it.
            if !filling && average < target - 48.0 * 250.0 {
                filling = true;
            }
            let free = size - padding;
            if free > 0 && !filling {
                let frames = free.min(queue.len() as u32 / 2);
                if frames > 0 {
                    let p = writer.GetBuffer(frames)? as *mut f32;
                    let gain = (volume.load(Ordering::Relaxed) as f32 / 100.0).powi(2);
                    for i in 0..frames as usize * 2 {
                        *p.add(i) = (queue.pop_front().unwrap() * gain).clamp(-1.0, 1.0);
                    }
                    writer.ReleaseBuffer(frames, 0)?;
                } else if free == size {
                    filling = true;
                }
            }
            std::thread::sleep(Duration::from_millis(4));
        }
    }
}

#[cfg(test)]
mod test {
    #[test]
    fn stretching_keeps_the_ends() {
        let pcm: Vec<f32> = (0..480).flat_map(|i| [i as f32, -(i as f32)]).collect();
        for frames in [468, 477, 479, 480, 481, 483, 492] {
            let mut out = Default::default();
            super::stretch(&pcm, frames, &mut out);
            assert_eq!(out.len(), frames * 2);
            assert!(out[0] == 0.0 && (out[frames * 2 - 2] - 479.0).abs() < 0.01);
            assert!(out.iter().step_by(2).zip(out.iter().skip(2).step_by(2)).all(|(a, b)| b > a));
        }
    }
}
