//! Watching side: receives, decodes and hands pictures to a presenter at an even pace.
use crate::decode::{Decoder, Picture};
use crate::encode::has_sps;
use crate::gpu::Gpu;
use crate::net::Net;
use crate::secure::Room;
use crate::signal::{Incoming, Signal};
use crate::{Ui, audio, short_name};
use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};
use str0m::change::SdpOffer;
use str0m::format::Codec;
use str0m::media::{KeyframeRequestKind, MediaData, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

/// Shows one picture. `None` clears the screen.
pub type Presenter = Box<dyn FnMut(&Gpu, Option<&Picture>) -> Result<()> + Send>;

#[derive(Default)]
pub struct Stats {
    pub width: AtomicU32,
    pub height: AtomicU32,
    pub frames: AtomicU64,
    pub bytes: AtomicU64,
    pub rtt_us: AtomicU64,
    pub breaks: AtomicU64,
    pub cushion_us: AtomicU64,
    pub sound: AtomicU32,
    pub sound_lost: AtomicU32,
    /// This computer cannot decode as fast as the pictures arrive.
    pub slow: AtomicU32,
    /// A quick response matters more than quality; may change at any time.
    pub fast: AtomicBool,
}

pub struct Options {
    pub signal_url: String,
    pub code: String,
    pub name: String,
    pub device: String,
    pub volume: Arc<AtomicU32>,
    pub fast: bool,
}

enum Video {
    Frame(Arc<[u8]>, u64, Instant),
    Clear,
}

pub struct Viewer {
    pub stats: Arc<Stats>,
    stop: Option<UnboundedSender<()>>,
    screen: Option<std::thread::JoinHandle<()>>,
}

impl Viewer {
    pub fn start(o: Options, ui: Ui, presenter: Presenter) -> Result<Viewer> {
        let gpu = Gpu::new(None)?;
        let stats = Arc::new(Stats { fast: AtomicBool::new(o.fast), ..Default::default() });
        let (video_tx, video_rx) = channel();
        let (key_tx, key_rx) = unbounded_channel();
        let (s, u) = (stats.clone(), ui.clone());
        let screen = std::thread::Builder::new().name("screen".into()).spawn(move || show(gpu, video_rx, key_tx, presenter, s, u))?;
        let (stop, stop_rx) = unbounded_channel();
        tokio::spawn(watch(o, ui, video_tx, key_rx, stats.clone(), stop_rx));
        Ok(Viewer { stats, stop: Some(stop), screen: Some(screen) })
    }
    pub fn status(&self) -> Value {
        let s = &self.stats;
        json!({
            "fast": s.fast.load(Relaxed), "width": s.width.load(Relaxed), "height": s.height.load(Relaxed), "frames": s.frames.load(Relaxed), "bytes": s.bytes.load(Relaxed),
            "rtt": s.rtt_us.load(Relaxed) as f64 / 1000.0, "breaks": s.breaks.load(Relaxed), "slow": s.slow.load(Relaxed), "sound": s.sound.load(Relaxed), "soundLost": s.sound_lost.load(Relaxed), "cushion": s.cushion_us.load(Relaxed) as f64 / 1000.0,
        })
    }
}

impl Drop for Viewer {
    fn drop(&mut self) {
        // `block_in_place` before the task is told to stop: it may be waiting its turn on this very thread, and
        // joining here would then wait for ever, along with every later start and stop.
        tokio::task::block_in_place(|| {
            self.stop = None;
            if let Some(t) = self.screen.take() {
                let _ = t.join();
            }
        });
    }
}

struct Link {
    rtc: Rtc,
    net: Net,
    fingerprint: String,
    video: Option<Mid>,
    started: Instant,
    connected: bool,
    lost_since: Option<Instant>,
    blocked: bool,
    need_key: Option<Instant>,
    last_video: Instant,
    sound: Sender<(Arc<[u8]>, u64)>,
}

fn fingerprint(sdp: &str) -> String {
    sdp.lines().find_map(|l| l.trim().strip_prefix("a=fingerprint:")).unwrap_or("").into()
}

impl Link {
    async fn open(sdp: &str, volume: Arc<AtomicU32>, stats: Arc<Stats>) -> Result<Link> {
        let mut net = Net::open().await?;
        let mut rtc = Rtc::builder()
            .clear_codecs()
            .enable_opus(true, true)
            .enable_h264(true)
            .set_stats_interval(Some(Duration::from_secs(1)))
            // Room for lost packets to be sent again before a frame is given up on.
            .set_reordering_size_video(4000)
            .build(Instant::now());
        for c in net.hosts() {
            rtc.add_local_candidate(c);
        }
        net.discover();
        let (sound, sound_rx) = channel();
        std::thread::Builder::new().name("sound".into()).spawn(move || audio::play(sound_rx, volume, stats))?;
        Ok(Link {
            rtc,
            net,
            fingerprint: fingerprint(sdp),
            video: None,
            started: Instant::now(),
            connected: false,
            lost_since: None,
            blocked: false,
            need_key: None,
            last_video: Instant::now(),
            sound,
        })
    }

    fn live(&self) -> bool {
        self.connected && self.lost_since.is_none()
    }

    /// Sends what is due and returns received media. Yields the next deadline.
    fn pump(&mut self, stats: &Stats, ui: &Ui, media: &mut Vec<MediaData>) -> Result<Instant> {
        loop {
            match self.rtc.poll_output()? {
                Output::Timeout(t) => return Ok(t),
                Output::Transmit(t) => self.net.send(t.source, t.destination, &t.contents),
                Output::Event(e) => match e {
                    Event::Connected => {
                        self.connected = true;
                        self.last_video = Instant::now();
                        crate::log::line("connected");
                        self.need_key = Some(Instant::now() + Duration::from_millis(1200)); // the host sends one unasked
                    }
                    Event::IceConnectionStateChange(IceConnectionState::Disconnected) => {
                        self.lost_since = Some(Instant::now());
                        ui("view-state", json!("reconnecting"));
                    }
                    Event::IceConnectionStateChange(IceConnectionState::Connected | IceConnectionState::Completed) => {
                        if self.lost_since.take().is_some() {
                            self.need_key = Some(Instant::now());
                            ui("view-state", json!("live"));
                        }
                    }
                    Event::MediaAdded(m) if m.kind.is_video() => self.video = Some(m.mid),
                    Event::MediaData(d) => {
                        stats.bytes.fetch_add(d.data.len() as u64, Relaxed);
                        media.push(d);
                    }
                    Event::PeerStats(p) => {
                        if let Some(r) = p.selected_candidate_pair.and_then(|c| c.current_round_trip_time) {
                            stats.rtt_us.store(r.as_micros() as u64, Relaxed);
                        }
                    }
                    Event::Closed => return Err(anyhow!("closed")),
                    _ => {}
                },
            }
        }
    }
}

async fn watch(o: Options, ui: Ui, video: Sender<Video>, mut key_rx: UnboundedReceiver<()>, stats: Arc<Stats>, mut stop: UnboundedReceiver<()>) {
    let room = Room::derive(&o.code);
    let proof = room.viewer_proof(&o.device);
    let mut signal = Signal::connect(format!("{}/room/{}/viewer", o.signal_url, room.id), "shoof1".into());
    ui("view-state", json!("connecting"));
    let mut id = String::new();
    let mut link: Option<Link> = None;
    let mut host_gone = false;
    let mut told = o.fast;
    let say = |id: &str, out: &UnboundedSender<Value>, v: Value| {
        let _ = out.send(json!({ "t": "sig", "d": room.seal(&format!("viewer>{id}"), &v) }));
    };
    loop {
        let fast = stats.fast.load(Relaxed);
        if fast != told {
            told = fast;
            say(&id, &signal.tx, json!({ "type": "mode", "fast": fast }));
        }
        // 1. Move the connection forward.
        let mut deadline = Instant::now() + Duration::from_millis(500);
        let (mut failed, mut again) = (false, false);
        if let Some(l) = &mut link {
            let mut media = vec![];
            match l.pump(&stats, &ui, &mut media) {
                Ok(t) => deadline = deadline.min(t),
                Err(_) => failed = true,
            }
            for d in media {
                if d.params.spec().codec == Codec::Opus {
                    let _ = l.sound.send((d.data, d.time.numer() as u64));
                    continue;
                }
                let key = has_sps(&d.data);
                l.last_video = Instant::now();
                if !d.contiguous && !key && l.need_key.is_none() {
                    stats.breaks.fetch_add(1, Relaxed);
                    crate::log::line("part of the picture was lost for good, asking for a whole one");
                    l.need_key = Some(Instant::now());
                }
                if key {
                    l.need_key = None;
                }
                // Until a fresh keyframe arrives the picture would only smear: hold the last good one.
                if l.need_key.is_none() {
                    let _ = video.send(Video::Frame(d.data, d.time.numer() as u64, Instant::now()));
                }
            }
            if let (Some(at), Some(mid), true) = (l.need_key, l.video, l.connected)
                && at <= Instant::now()
            {
                if let Some(mut w) = l.rtc.writer(mid) {
                    let _ = w.request_keyframe(None, KeyframeRequestKind::Pli);
                }
                l.need_key = Some(Instant::now() + Duration::from_millis(500));
                deadline = Instant::now();
            }
            if !l.connected && !l.blocked && l.started.elapsed() > Duration::from_secs(20) {
                l.blocked = true;
                ui("view-state", json!("blocked"));
            }
            // Even a still screen is sent 10 times a second, so silence means something broke.
            if l.live() && l.last_video.elapsed() > Duration::from_secs(8) {
                crate::log::line("no pictures for 8 s, connecting again");
                (failed, again) = (true, true);
            }
            failed |= !l.rtc.is_alive() || l.lost_since.is_some_and(|t| t.elapsed() > Duration::from_secs(20));
            if failed || (host_gone && !l.live()) {
                link = None;
                let _ = video.send(Video::Clear);
                ui("view-state", json!(if host_gone { "waiting" } else { "reconnecting" }));
                if again {
                    say(&id, &signal.tx, json!({ "type": "hello", "name": o.name, "proof": proof, "connected": false, "fast": told }));
                }
            }
        }

        // 2. Wait for something to happen.
        tokio::select! {
            biased;
            _ = stop.recv() => break,
            p = async { match &mut link { Some(l) => l.net.rx.recv().await, None => std::future::pending().await } } => {
                let (Some(l), Some(p)) = (&mut link, p) else { continue };
                match l.net.discovered(&p) {
                    Some(Some(c)) => if let Some(c) = l.rtc.add_local_candidate(c) {
                        say(&id, &signal.tx, json!({ "type": "ice", "candidate": { "candidate": c.to_sdp_string(), "sdpMLineIndex": 0 } }));
                    },
                    Some(None) => {}
                    None => if let Ok(contents) = p.data.as_slice().try_into() {
                        let _ = l.rtc.handle_input(Input::Receive(p.at, Receive { proto: Protocol::Udp, source: p.from, destination: p.local, contents }));
                    }
                }
            }
            _ = key_rx.recv() => if let Some(l) = &mut link && l.need_key.is_none() { l.need_key = Some(Instant::now()) },
            m = signal.rx.recv() => match m {
                Some(Incoming::Fatal(code)) => { ui("view-fatal", json!(code)); break }
                None => break,
                Some(Incoming::Message(m)) => {
                    crate::log::line(&format!("server: {} {}", m["t"].as_str().unwrap_or("?"), if m["online"].is_boolean() { m["online"].to_string() } else { String::new() }));
                    let presence = match m["t"].as_str() {
                        Some("welcome") => {
                            id = m["id"].as_str().unwrap_or("").into();
                            Some(m["online"] == true)
                        }
                        Some("host") => Some(m["online"] == true),
                        Some("sig") => {
                            let Some(v) = m["d"].as_str().and_then(|d| room.unseal(&format!("host>{id}"), d).ok()) else { continue };
                            if v["name"].is_string() { ui("host-name", json!(short_name(&v["name"]))) }
                            match v["type"].as_str() {
                                Some("asking") => ui("view-state", json!("asking")),
                                Some("bye") => {
                                    link = None;
                                    let _ = video.send(Video::Clear);
                                    ui("view-state", json!("waiting"));
                                }
                                Some("offer") => if let Some(sdp) = v["sdp"].as_str() {
                                    if link.as_ref().is_none_or(|l| l.fingerprint != fingerprint(sdp)) {
                                        link = Link::open(sdp, o.volume.clone(), stats.clone()).await.ok();
                                    }
                                    let answer = link.as_mut().context("no network").and_then(|l| Ok(l.rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(sdp)?)?));
                                    match answer {
                                        Ok(a) => say(&id, &signal.tx, json!({ "type": "answer", "sdp": a.to_sdp_string() })),
                                        Err(e) => { crate::log::line(&format!("offer refused: {e:#}")); link = None }
                                    }
                                },
                                Some("relay") => if let (Some(l), Some(relay)) = (&mut link, v["id"].as_str().filter(|r| r.len() == 64 && r.bytes().all(|b| b.is_ascii_hexdigit()))) {
                                    crate::log::line("no direct path yet, preparing the way round");
                                    if let Some(c) = l.net.open_relay(&o.signal_url, relay, false).and_then(|c| l.rtc.add_local_candidate(c)) {
                                        say(&id, &signal.tx, json!({ "type": "ice", "candidate": { "candidate": c.to_sdp_string(), "sdpMLineIndex": 0 } }));
                                    }
                                },
                                Some("ice") => if let (Some(l), Some(c)) = (&mut link, v["candidate"]["candidate"].as_str()) {
                                    if let Ok(c) = Candidate::from_sdp_string(c) { l.rtc.add_remote_candidate(c) }
                                },
                                _ => {}
                            }
                            None
                        }
                        _ => None,
                    };
                    let connected = link.as_ref().is_some_and(|l| l.live());
                    match presence {
                        Some(true) => {
                            host_gone = false;
                            say(&id, &signal.tx, json!({ "type": "hello", "name": o.name, "proof": proof, "connected": connected, "fast": told }));
                            if !connected { ui("view-state", json!("connecting")) }
                        }
                        // If video still flows, the host only lost the signaling server: keep watching.
                        Some(false) => {
                            host_gone = true;
                            if !connected { link = None; ui("view-state", json!("waiting")) }
                        }
                        None => {}
                    }
                }
            },
            _ = tokio::time::sleep_until(deadline.into()) => {}
        }
        if let Some(l) = &mut link {
            let _ = l.rtc.handle_input(Input::Timeout(Instant::now()));
        }
    }
    if let Some(l) = &mut link {
        let _ = l.rtc.close();
        goodbye(&mut l.rtc, &l.net);
    }
    crate::log::line("stopped watching");
}

/// Sends what is left to say, past any other news that is still queued.
pub(crate) fn goodbye(rtc: &mut Rtc, net: &Net) {
    for _ in 0..500 {
        match rtc.poll_output() {
            Ok(Output::Transmit(t)) => net.send(t.source, t.destination, &t.contents),
            Ok(Output::Event(_)) => {}
            _ => return,
        }
    }
}

/// Delays every picture by the same amount, so late or repeated packets are already here when their
/// turn comes. Favours an unbroken picture over a short delay, and gives the time back only slowly.
struct Cushion {
    lateness: VecDeque<f64>, // seconds after the fastest possible arrival
    epoch: Instant,
    size: f64,
    fast: bool,
}
const FIRST_CUSHION: f64 = 1.4;
const LEAST_CUSHION: f64 = 0.8;
const MOST_CUSHION: f64 = 3.0;

impl Cushion {
    fn new(fast: bool) -> Cushion {
        Cushion { lateness: VecDeque::new(), epoch: Instant::now(), size: if fast { 0.05 } else { FIRST_CUSHION }, fast }
    }
    fn prefer(&mut self, fast: bool) {
        if fast != self.fast {
            (self.fast, self.size) = (fast, if fast { 0.05 } else { FIRST_CUSHION });
        }
    }
    fn due(&mut self, ticks: u64, arrival: Instant, rtt: f64) -> Instant {
        let t = arrival.saturating_duration_since(self.epoch).as_secs_f64() - ticks as f64 / 90_000.0;
        self.lateness.push_back(t);
        let (window, usual, least, most) = if self.fast { (600, 985, 0.02, 0.3) } else { (1800, 995, LEAST_CUSHION, MOST_CUSHION) };
        while self.lateness.len() > window {
            self.lateness.pop_front();
        }
        let mut sorted: Vec<f64> = self.lateness.iter().copied().collect();
        sorted.sort_by(f64::total_cmp);
        let fastest = sorted[0];
        let spread = sorted[(sorted.len() - 1) * usual / 1000] - fastest;
        // Time for a lost packet to be asked for and sent again more than once.
        let wanted = if self.fast { spread * 1.1 + 0.01 } else { (spread * 1.2 + 0.15).max(0.1 + 5.0 * rtt) }.clamp(least, most);
        // Too late already: the picture stands still for this moment anyway. Go on from here with more
        // room instead of racing through the pictures that were missed.
        let late = t - fastest - self.size;
        if late > 0.0 && self.lateness.len() > 30 {
            self.size = (self.size + late + if self.fast { 0.005 } else { 0.05 }).min(most);
        }
        // Growing a little per picture looks like nothing, and the sound can follow (see `audio::play`).
        self.size += (wanted - self.size).clamp(if self.fast { -0.001 } else { -0.0001 }, if self.fast { 0.004 } else { 0.0004 });
        arrival + Duration::from_secs_f64((fastest + self.size - t).clamp(0.0, most))
    }
}

fn show(mut gpu: Gpu, rx: Receiver<Video>, need_key: UnboundedSender<()>, mut present: Presenter, stats: Arc<Stats>, ui: Ui) {
    unsafe {
        use windows::Win32::System::{Com::*, Power::*, Threading::*};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
        SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
    }
    let _wifi = crate::wifi::Steady::new();
    let (mut decoder, mut cushion, mut live) = (None, Cushion::new(stats.fast.load(Relaxed)), false);
    let mut waiting: VecDeque<Video> = VecDeque::new();
    let mut shown = Instant::now(); // when the screen last changed
    let mut wait_key = false; // pictures were thrown away: only a whole one can follow
    let mut empty = 0; // pictures given to the decoder since one came out
    let mut failures = 0;
    let mut logged = Instant::now();
    loop {
        waiting.extend(rx.try_iter());
        let Some(m) = waiting.pop_front().or_else(|| rx.recv().ok()) else { break };
        let (data, ticks, arrival) = match m {
            Video::Frame(d, t, a) => (d, t, a),
            Video::Clear => {
                (decoder, live, cushion, wait_key, empty) = (None, false, Cushion::new(stats.fast.load(Relaxed)), false, 0);
                let _ = present(&gpu, None);
                continue;
            }
        };
        cushion.prefer(stats.fast.load(Relaxed));
        let due = cushion.due(ticks, arrival, stats.rtt_us.load(Relaxed) as f64 / 1e6);
        stats.cushion_us.store((cushion.size * 1e6) as u64, Relaxed);
        if wait_key && !has_sps(&data) {
            continue;
        }
        wait_key = false;
        // This computer is too slow for the stream. Showing fewer pictures usually is enough to catch
        // up; if it is not, jump ahead. Never stop showing.
        if due.elapsed() > Duration::from_millis(if cushion.fast { 350 } else { 1200 }) {
            crate::log::line(&format!("decoding is {} ms behind, jumping ahead", due.elapsed().as_millis()));
            stats.slow.fetch_add(1, Relaxed);
            waiting.extend(rx.try_iter());
            let key = waiting.iter().rposition(|v| matches!(v, Video::Frame(d, ..) if has_sps(d)));
            let clear = waiting.iter().rposition(|v| matches!(v, Video::Clear));
            match key.max(clear) {
                Some(i) => drop(waiting.drain(..i)),
                None => {
                    waiting.clear();
                    wait_key = true;
                    let _ = need_key.send(());
                }
            }
            continue;
        }
        if decoder.is_none() {
            decoder = Decoder::new(&gpu).inspect_err(|e| ui("view-error", json!(format!("{e:#}")))).ok();
            empty = 0;
        }
        #[cfg(feature = "testing")]
        if let Some(ms) = std::env::var("SLOW").ok().and_then(|v| v.parse().ok()) {
            std::thread::sleep(Duration::from_millis(ms)); // a viewer whose computer cannot keep up
        }
        let behind = !waiting.is_empty() && due.elapsed() > Duration::from_millis(if cushion.fast { 20 } else { 40 });
        let mut error = None;
        empty += 1;
        let result = match &mut decoder {
            None => Err(anyhow!("no decoder")),
            Some(d) => d.decode(&data, |picture| {
                empty = 0;
                if behind && shown.elapsed() < Duration::from_millis(45) {
                    return;
                }
                std::thread::sleep(due.saturating_duration_since(Instant::now()));
                stats.width.store(picture.size.0, Relaxed);
                stats.height.store(picture.size.1, Relaxed);
                stats.frames.fetch_add(1, Relaxed);
                error = present(&gpu, Some(&picture)).err();
                shown = Instant::now();
                if !live {
                    live = true;
                    ui("view-state", json!("live"));
                }
            }),
        };
        if logged.elapsed() > Duration::from_secs(5) {
            logged = Instant::now();
            crate::log::line(&format!(
                "watch: {}x{} frames {} cushion {:.0} ms rtt {:.0} ms breaks {} waiting {}",
                stats.width.load(Relaxed), stats.height.load(Relaxed), stats.frames.load(Relaxed), cushion.size * 1e3,
                stats.rtt_us.load(Relaxed) as f64 / 1e3, stats.breaks.load(Relaxed), waiting.len()
            ));
        }
        let broken = result.err().or(error).or_else(|| (empty > 60).then(|| anyhow!("the decoder gives no pictures")));
        let Some(e) = broken else {
            failures = 0;
            continue;
        };
        failures += 1;
        if failures < 4 || failures % 100 == 0 {
            crate::log::line(&format!("showing failed ({failures}): {e:#}"));
        }
        (decoder, wait_key) = (None, true);
        let _ = need_key.send(());
        // The graphics driver restarted, or something else a fresh start may cure.
        if failures > 2 || unsafe { gpu.device.GetDeviceRemovedReason() }.is_err() {
            let _ = present(&gpu, None);
            std::thread::sleep(Duration::from_millis(200));
            if let Ok(new) = Gpu::new(None) {
                gpu = new;
            }
        }
    }
}
