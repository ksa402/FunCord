//! Sharing side: one capture, at most three encodes, any number of viewers.
//! Each viewer decides between quality (the default) and a quick response; the quick ones get their own encode.
//! Size and frame rate stay as chosen. Only when several people watch and one connection is far
//! slower than the rest does that one viewer get a lighter stream, so nobody degrades the others.
use crate::present::{Mirror, Surface};
use crate::capture::{Grab, Grabber, Pace, Source};
use crate::encode::{Encoded, Encoder, Settings};
use crate::gpu::{Gpu, Scaler, fit};
use crate::net::Net;
use crate::secure::Room;
use crate::signal::{Incoming, Signal};
use crate::{Ui, audio, short_name};
use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use str0m::bwe::{Bitrate, BweKind};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::format::Codec;
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use windows::Win32::Graphics::Direct3D11::{D3D11_BIND_RENDER_TARGET, ID3D11Texture2D};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_NV12;

const MAIN: u8 = 0;
const LITE: u8 = 1;
/// For viewers who prefer a quick response over quality.
const PROMPT: u8 = 2;
const TIERS: [u8; 3] = [MAIN, LITE, PROMPT];
const AUDIO_BPS: u32 = 170_000;

const CONNECTING: u8 = 1;
const LIVE: u8 = 2;
const FAILED: u8 = 3;

pub struct Options {
    pub signal_url: String,
    pub code: String,
    pub token: String,
    pub name: String,
    pub source: Source,
    pub max_size: (u32, u32),
    pub fps: u32,
    pub audio: bool,
    /// Sharing in a room, where FunCord itself also plays the others' sound.
    pub room: bool,
    /// Leave out the sound of voice programs (Discord).
    pub no_voice: bool,
    pub force_software: bool,
}

enum Cmd {
    Answer(String),
    Ice(String),
    Video(u8, Arc<Encoded>),
    Audio(Arc<[u8]>, u64),
}

struct Peer {
    name: String,
    proof: String,
    tx: UnboundedSender<Cmd>,
    rx: Mutex<Option<UnboundedReceiver<Cmd>>>,
    state: AtomicU8,
    tier: AtomicU8,
    prompt: AtomicBool,
    estimate: AtomicU64,
    /// Bytes waiting for their turn on the connection.
    backlog: AtomicU64,
    /// The speed of the connection is still being measured.
    measuring: AtomicBool,
    bytes: AtomicU64,
    frames: AtomicU64,
}

struct Shared {
    peers: Mutex<BTreeMap<String, Arc<Peer>>>,
    want_key: [AtomicBool; 3],
    stop: Arc<AtomicBool>,
    base: Instant,
    audio: bool,
    name: String,
    /// What the full stream may use at most, in bits per second.
    ceiling: AtomicU64,
    info: Mutex<Value>,
    /// Shows the one who shares what the others get to see.
    mirror: Mutex<Option<Mirror>>,
    ui: Ui,
}

impl Shared {
    fn live(&self) -> Vec<(String, Arc<Peer>)> {
        let peers = self.peers.lock().unwrap();
        peers.iter().filter(|(_, p)| p.state.load(Relaxed) == LIVE).map(|(i, p)| (i.clone(), p.clone())).collect()
    }
}

enum Control {
    Kick(String),
}

pub struct Host {
    shared: Arc<Shared>,
    source: Source,
    control: UnboundedSender<Control>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl Host {
    /// Opens the capture before returning, so a failure can be shown right away.
    pub fn start(o: Options, ui: Ui) -> Result<Host> {
        let stop = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Shared {
            peers: Default::default(),
            want_key: Default::default(),
            stop: stop.clone(),
            base: Instant::now(),
            audio: o.audio,
            name: o.name.clone(),
            ceiling: AtomicU64::new(20_000_000),
            info: Mutex::new(json!({})),
            mirror: Mutex::new(None),
            ui,
        });
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let mut threads = vec![];
        let s = shared.clone();
        let (source, max, fps, soft) = (o.source.clone(), o.max_size, o.fps, o.force_software);
        threads.push(std::thread::Builder::new().name("capture".into()).spawn(move || {
            unsafe {
                use windows::Win32::System::{Com::*, Power::*, Threading::*};
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
                SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
            }
            let grab = match Grabber::open(&source) {
                Ok(g) => g,
                Err(e) => return drop(ready_tx.send(Err(e))),
            };
            let _ = ready_tx.send(Ok(()));
            let _wifi = crate::wifi::Steady::new();
            let end = Engine::new(s.clone(), source, grab, max, fps, soft).run();
            crate::log::line(&format!("sharing ended: {:?}", end.as_ref().err()));
            if !s.stop.load(Relaxed) {
                (s.ui)("host-ended", json!(end.err().map(|e| format!("{e:#}"))));
            }
        })?);
        ready_rx.recv().context("capture thread died")??;
        if o.audio {
            let (s, stop, mode) = (shared.clone(), stop.clone(), audio::Mode { no_voice: o.no_voice, not_us: o.room });
            threads.push(std::thread::Builder::new().name("sound".into()).spawn(move || {
                let ui = s.ui.clone();
                audio::capture(stop, mode, ui, |packet, position| {
                    for (_, p) in s.live() {
                        let _ = p.tx.send(Cmd::Audio(packet.clone(), position));
                    }
                });
            })?);
        }
        let (control, control_rx) = unbounded_channel();
        let source = o.source.clone();
        tokio::spawn(manage(shared.clone(), o, control_rx));
        Ok(Host { shared, source, control, threads })
    }

    pub fn mirror(&self, on: Surface) {
        let name = if let Source::Monitor(n) = &self.source { Some(n.clone()) } else { None };
        *self.shared.mirror.lock().unwrap() = Some(on.mirror(name));
    }
    pub fn kick(&self, id: &str) {
        let _ = self.control.send(Control::Kick(id.into()));
    }
    pub fn status(&self) -> Value {
        let peers = self.shared.peers.lock().unwrap();
        let list: Vec<Value> = peers
            .iter()
            .map(|(id, p)| {
                json!({
                    "id": id, "name": p.name, "proof": p.proof, "state": p.state.load(Relaxed), "lite": p.tier.load(Relaxed) == LITE, "fast": p.prompt.load(Relaxed),
                    "bytes": p.bytes.load(Relaxed), "frames": p.frames.load(Relaxed), "estimate": p.estimate.load(Relaxed),
                })
            })
            .collect();
        json!({ "viewers": list, "video": *self.shared.info.lock().unwrap(), "ms": self.shared.base.elapsed().as_millis() as u64 })
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.shared.stop.store(true, Relaxed);
        tokio::task::block_in_place(|| {
            for t in self.threads.drain(..) {
                let _ = t.join();
            }
        });
        // Dropping `control` makes `manage` say goodbye to the viewers and disconnect.
    }
}

// ---- Signaling ----

fn say(room: &Room, out: &UnboundedSender<Value>, to: &str, value: Value) {
    let _ = out.send(json!({ "t": "sig", "to": to, "d": room.seal(&format!("host>{to}"), &value) }));
}

async fn manage(shared: Arc<Shared>, o: Options, mut control: UnboundedReceiver<Control>) {
    let room = Room::derive(&o.code);
    let mut signal = Signal::connect(format!("{}/room/{}/host", o.signal_url, room.id), format!("shoof1, {}", o.token));
    // Whoever has the code may watch. Those sent away stay out until the next time something is shared.
    let mut banned: HashSet<String> = HashSet::new();
    let remove = |id: &str| {
        // Dropping the peer closes its command channel, which ends its connection.
        shared.peers.lock().unwrap().remove(id);
    };
    let admit = |id: &str, peer: &Arc<Peer>, out: &UnboundedSender<Value>| {
        peer.state.store(CONNECTING, Relaxed);
        if let Some(rx) = peer.rx.lock().unwrap().take() {
            let (shared, room, out) = (shared.clone(), room.clone(), out.clone());
            tokio::spawn(serve(shared, room, o.signal_url.clone(), out, id.to_string(), Arc::downgrade(peer), rx));
        }
    };
    loop {
        tokio::select! {
            c = control.recv() => match c {
                None => break,
                Some(Control::Kick(id)) => {
                    if let Some(p) = shared.peers.lock().unwrap().get(&id) { banned.insert(p.proof.clone()); }
                    let _ = signal.tx.send(json!({ "t": "kick", "to": id }));
                    remove(&id);
                }
            },
            m = signal.rx.recv() => {
                let m = match m {
                    Some(Incoming::Message(m)) => m,
                    Some(Incoming::Fatal(code)) => { (shared.ui)("host-fatal", json!(code)); break }
                    None => break,
                };
                match m["t"].as_str() {
                    // After reconnecting: forget viewers who left meanwhile, keep those still watching.
                    Some("viewers") => {
                        let here: HashSet<&str> = m["ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                        let gone: Vec<String> = shared.peers.lock().unwrap().iter()
                            .filter(|(id, p)| !here.contains(id.as_str()) && p.state.load(Relaxed) != LIVE).map(|(id, _)| id.clone()).collect();
                        gone.iter().for_each(|id| remove(id));
                    }
                    Some("leave") => if let Some(id) = m["id"].as_str() { crate::log::line("a viewer left"); remove(id) },
                    Some("sig") => {
                        let (Some(from), Some(d)) = (m["from"].as_str(), m["d"].as_str()) else { continue };
                        let Ok(v) = room.unseal(&format!("viewer>{from}"), d) else { continue };
                        let peer = shared.peers.lock().unwrap().get(from).cloned();
                        match v["type"].as_str() {
                            Some("hello") => {
                                let Some(proof) = v["proof"].as_str().filter(|p| p.len() == 64 && p.bytes().all(|b| b.is_ascii_hexdigit())) else { continue };
                                if banned.contains(proof) {
                                    let _ = signal.tx.send(json!({ "t": "kick", "to": from }));
                                    continue;
                                }
                                if let Some(p) = &peer {
                                    let state = p.state.load(Relaxed);
                                    if state == LIVE && v["connected"] == true { continue }
                                }
                                let same: Vec<String> = shared.peers.lock().unwrap().iter().filter(|(_, p)| p.proof == proof).map(|(id, _)| id.clone()).collect();
                                same.iter().for_each(|id| remove(id));
                                let (tx, rx) = unbounded_channel();
                                let peer = Arc::new(Peer {
                                    name: short_name(&v["name"]), proof: proof.into(), tx, rx: Mutex::new(Some(rx)), state: AtomicU8::new(CONNECTING), tier: AtomicU8::new(if v["fast"] == true { PROMPT } else { MAIN }), prompt: AtomicBool::new(v["fast"] == true),
                                    estimate: AtomicU64::new(0), backlog: AtomicU64::new(0), measuring: AtomicBool::new(false), bytes: AtomicU64::new(0), frames: AtomicU64::new(0),
                                });
                                shared.peers.lock().unwrap().insert(from.into(), peer.clone());
                                admit(from, &peer, &signal.tx);
                            }
                            Some("mode") => if let Some(p) = peer { p.prompt.store(v["fast"] == true, Relaxed) },
                            Some("answer") => if let (Some(p), Some(s)) = (peer, v["sdp"].as_str()) { let _ = p.tx.send(Cmd::Answer(s.into())); },
                            Some("ice") => if let (Some(p), Some(c)) = (peer, v["candidate"]["candidate"].as_str()) { let _ = p.tx.send(Cmd::Ice(c.into())); },
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    let ids: Vec<String> = shared.peers.lock().unwrap().keys().cloned().collect();
    for id in ids {
        say(&room, &signal.tx, &id, json!({ "type": "bye" }));
        remove(&id);
    }
}

// ---- One viewer's connection ----

async fn serve(shared: Arc<Shared>, room: Room, server: String, out: UnboundedSender<Value>, id: String, peer: std::sync::Weak<Peer>, mut rx: UnboundedReceiver<Cmd>) {
    for attempt in 0..6 {
        let Some(p) = peer.upgrade() else { return };
        p.state.store(CONNECTING, Relaxed);
        drop(p); // the task must not keep its own peer alive
        match connection(&shared, &room, &server, &out, &id, &peer, &mut rx).await {
            Ok(()) => return, // removed
            Err(e) => crate::log::line(&format!("viewer connection {attempt}: {e:#}")),
        }
        if let Some(p) = peer.upgrade() {
            p.state.store(FAILED, Relaxed);
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// Bandwidth probes space packets far closer than the system timer can tell apart; sleeping through
/// that spacing makes a fast network look slow. Such short waits (a few ms per probe) yield instead.
async fn until(deadline: Instant) {
    if deadline.saturating_duration_since(Instant::now()) < Duration::from_micros(1200) {
        tokio::task::yield_now().await;
    } else {
        tokio::time::sleep_until((deadline - Duration::from_millis(1)).into()).await;
    }
}

fn payload(rtc: &mut Rtc, mid: Mid, codec: Codec) -> Option<Pt> {
    let w = rtc.writer(mid)?;
    w.payload_params()
        .filter(|p| p.spec().codec == codec)
        .max_by_key(|p| {
            let f = p.spec().format;
            (f.packetization_mode == Some(1), f.profile_level_id.unwrap_or(0) >> 16)
        })
        .map(|p| p.pt())
}

async fn connection(
    shared: &Shared,
    room: &Room,
    server: &str,
    out: &UnboundedSender<Value>,
    id: &str,
    weak: &std::sync::Weak<Peer>,
    rx: &mut UnboundedReceiver<Cmd>,
) -> Result<()> {
    let mut net = Net::open().await?;
    let viewers = shared.peers.lock().unwrap().len().max(1) as u64;
    let ceiling = shared.ceiling.load(Relaxed);
    let first_guess = (ceiling / 2 / viewers).clamp(3_000_000, 8_000_000);
    let mut config = Rtc::builder()
        .clear_codecs()
        // Each sound packet also carries earlier ones, so a lost packet is not heard.
        .enable_opus(true, true)
        .enable_h264(true)
        .enable_bwe(Some(Bitrate::bps(first_guess)))
        .set_bwe_smoothing(false)
        .set_stats_interval(Some(Duration::from_secs(1)))
        .set_send_buffer_video(6000);
    config.codec_config().set_red_distances(&[1, 3]);
    let mut rtc = config.build(Instant::now());
    for c in net.hosts() {
        rtc.add_local_candidate(c);
    }
    let mut api = rtc.sdp_api();
    let video = api.add_media(MediaKind::Video, Direction::SendOnly, Some("funcord".into()), Some("screen".into()), None);
    let sound = shared.audio.then(|| api.add_media(MediaKind::Audio, Direction::SendOnly, Some("funcord".into()), Some("sound".into()), None));
    let (offer, pending) = api.apply().context("no offer")?;
    let mut pending: Option<SdpPendingOffer> = Some(pending);
    say(room, out, id, json!({ "type": "offer", "sdp": offer.to_sdp_string(), "name": shared.name }));
    net.discover();
    rtc.bwe().set_bitrate(Bitrate::ZERO, Bitrate::bps(ceiling + ceiling / 5));

    let started = Instant::now();
    let mut lost_since: Option<Instant> = None;
    let (mut connected, mut relayed, mut tier, mut wait_key) = (false, false, 255u8, true);
    let (mut video_pt, mut sound_pt) = (None, None);
    let mut estimate = first_guess;
    // Bytes handed to the pacer but not on the wire yet.
    let mut backlog = 0i64;
    let mut waiting_since: Option<Instant> = None;
    let mut measuring: Option<Instant> = None;
    loop {
        let deadline = loop {
            match rtc.poll_output()? {
                Output::Timeout(t) => break t,
                Output::Transmit(t) => {
                    backlog = (backlog - t.contents.len() as i64).max(0);
                    if let Some(p) = weak.upgrade() {
                        p.bytes.fetch_add(t.contents.len() as u64, Relaxed);
                    }
                    if connected && t.contents.len() > 1000 {
                        net.prioritise(t.source, t.destination);
                    }
                    net.send(t.source, t.destination, &t.contents);
                }
                Output::Event(e) => match e {
                    Event::Connected => {
                        connected = true;
                        crate::log::line("viewer connected");
                        // A still screen needs next to nothing, which would leave the speed of the connection
                        // unknown until a game starts. Fill it up for a few seconds to find out.
                        measuring = Some(Instant::now());
                        rtc.bwe().set_bitrate(Bitrate::bps(ceiling), Bitrate::bps(ceiling + ceiling / 5));
                        video_pt = payload(&mut rtc, video, Codec::H264);
                        sound_pt = sound.and_then(|m| payload(&mut rtc, m, Codec::Opus));
                        if video_pt.is_none() {
                            return Err(anyhow!("viewer has no H.264"));
                        }
                        if let Some(p) = weak.upgrade() {
                            p.estimate.store(estimate, Relaxed);
                            p.measuring.store(true, Relaxed);
                            p.state.store(LIVE, Relaxed);
                            shared.want_key[p.tier.load(Relaxed) as usize].store(true, Relaxed);
                        }
                    }
                    Event::IceConnectionStateChange(IceConnectionState::Disconnected) => lost_since = Some(Instant::now()),
                    Event::IceConnectionStateChange(IceConnectionState::Connected | IceConnectionState::Completed) => lost_since = None,
                    Event::EgressBitrateEstimate(BweKind::Twcc { estimate: e, .. }) => {
                        estimate = e.as_u64();
                        if let Some(p) = weak.upgrade() {
                            p.estimate.store(estimate, Relaxed);
                        }
                    }
                    Event::KeyframeRequest(_) if tier < 3 => shared.want_key[tier as usize].store(true, Relaxed),
                    Event::Closed => return Err(anyhow!("closed by viewer")),
                    _ => {}
                },
            }
        };
        if measuring.is_some_and(|t| t.elapsed() > Duration::from_secs(if tier == PROMPT { 4 } else { 10 })) {
            measuring = None;
            if let Some(p) = weak.upgrade() {
                p.measuring.store(false, Relaxed);
            }
            rtc.bwe().set_bitrate(Bitrate::ZERO, Bitrate::bps(ceiling + ceiling / 5));
        }
        if !rtc.is_alive() || lost_since.is_some_and(|t| t.elapsed() > Duration::from_secs(5)) {
            return Err(anyhow!("connection lost"));
        }
        if !connected && !relayed && started.elapsed() > crate::net::PATIENCE {
            relayed = true;
            crate::log::line("no direct path yet, preparing the way round");
            let relay = crate::secure::random_hex();
            say(room, out, id, json!({ "type": "relay", "id": relay }));
            if let Some(c) = net.open_relay(server, &relay, true).and_then(|c| rtc.add_local_candidate(c)) {
                say(room, out, id, json!({ "type": "ice", "candidate": { "candidate": c.to_sdp_string(), "sdpMLineIndex": 0 } }));
            }
        }
        if !connected && started.elapsed() > Duration::from_secs(25) {
            return Err(anyhow!("no path"));
        }
        let deadline = deadline.min(Instant::now() + Duration::from_millis(500));
        tokio::select! {
            biased;
            p = net.rx.recv() => {
                let p = p.context("network closed")?;
                match net.discovered(&p) {
                    Some(Some(c)) => {
                        if let Some(c) = rtc.add_local_candidate(c) {
                            say(room, out, id, json!({ "type": "ice", "candidate": { "candidate": c.to_sdp_string(), "sdpMLineIndex": 0 } }));
                        }
                    }
                    Some(None) => {}
                    None => if let Ok(contents) = p.data.as_slice().try_into() {
                        rtc.handle_input(Input::Receive(p.at, Receive { proto: Protocol::Udp, source: p.from, destination: p.local, contents }))?;
                    }
                }
            }
            c = rx.recv() => match c {
                None => {
                    let _ = rtc.close();
                    crate::viewer::goodbye(&mut rtc, &net);
                    return Ok(());
                }
                Some(Cmd::Answer(sdp)) => if let Some(p) = pending.take() {
                    rtc.sdp_api().accept_answer(p, SdpAnswer::from_sdp_string(&sdp)?)?;
                },
                Some(Cmd::Ice(c)) => if let Ok(c) = Candidate::from_sdp_string(&c) { rtc.add_remote_candidate(c) },
                Some(Cmd::Video(t, frame)) => {
                    let Some(pt) = video_pt else { continue };
                    if t != tier {
                        tier = t;
                        wait_key = true;
                    }
                    // The encoder is told to spend less long before this. Skipping ahead is the last resort.
                    let queued = backlog as f64 * 8.0 / estimate.max(1_000_000) as f64; // seconds
                    let most = if tier == PROMPT { 0.3 } else { MOST_QUEUED };
                    if queued > most && !wait_key {
                        crate::log::line(&format!("skipping ahead: {queued:.1} s queued at {:.1} Mbps", estimate as f64 / 1e6));
                        wait_key = true;
                    }
                    if wait_key {
                        // Whatever the numbers say, never hold the picture for long.
                        let patient = waiting_since.get_or_insert_with(Instant::now).elapsed() < Duration::from_secs(2);
                        if !frame.key || (queued > most / 2.0 && patient) {
                            shared.want_key[t as usize].store(true, Relaxed);
                            continue;
                        }
                        if !patient {
                            backlog = 0;
                        }
                    }
                    (wait_key, waiting_since) = (false, None);
                    backlog += frame.data.len() as i64;
                    let ticks = frame.captured.saturating_duration_since(shared.base).as_micros() as u64 * 9 / 100;
                    if let Some(w) = rtc.writer(video) {
                        w.write(pt, frame.captured, MediaTime::from_90khz(ticks), frame.data.clone())?;
                    }
                    if let Some(p) = weak.upgrade() {
                        p.frames.fetch_add(1, Relaxed);
                        p.backlog.store(backlog as u64, Relaxed);
                    }
                }
                Some(Cmd::Audio(packet, position)) => if let (Some(m), Some(pt)) = (sound, sound_pt) {
                    if let Some(w) = rtc.writer(m) {
                        w.write(pt, Instant::now(), MediaTime::new(position, Frequency::FORTY_EIGHT_KHZ), packet)?;
                    }
                },
            },
            _ = until(deadline) => {}
        }
        rtc.handle_input(Input::Timeout(Instant::now()))?;
    }
}

// ---- Capture and encoding ----

/// Seconds of video that may wait for the connection; the viewer's cushion can hide this much.
const MOST_QUEUED: f64 = 1.5;

struct Tier {
    encoder: Encoder,
    /// When a compressed picture last came out, in ms since `Shared::base`.
    alive: Arc<AtomicU64>,
    scaler: Scaler,
    ring: Vec<ID3D11Texture2D>,
    n: usize,
    bitrate: u32,
    /// Pictures per second right now. As chosen, unless the connection cannot carry even a poor picture.
    rate: u32,
    last_frame: Instant,
    last_key: Instant,
    last_used: Instant,
    opened: Instant,
}

struct Engine {
    shared: Arc<Shared>,
    source: Source,
    grab: Grabber,
    max: (u32, u32),
    fps: u32,
    software: bool,
    tiers: [Option<Tier>; 3],
    /// The quick stream is 1080p because the connection is too weak for more; and since when it could change back.
    small: (bool, Instant),
    failures: u32,
    logged: Instant,
    /// The graphics card has no time for the best compression (a game is running): keep the frame rate.
    busy: bool,
    /// Skipped pictures at the start of the current two seconds.
    missed: (Instant, u64),
}

/// Generous for screen text in motion: about 45 Mbps at 2K60.
fn best_bitrate((w, h): (u32, u32), fps: u32) -> u32 {
    let base = w as f64 * h as f64 * 60.0 * 0.2;
    (base * if fps > 60 { 1.4 } else { 1.0 }).clamp(8e6, 100e6) as u32
}

/// The chosen pictures per second, unless `bitrate` is so low that the encoder could not obey it.
fn pick_rate((w, h): (u32, u32), fps: u32, now: u32, bitrate: u32) -> u32 {
    let needs = |rate: u32| w as f64 * h as f64 * rate as f64 * 0.018 * if rate > now { 1.5 } else { 1.0 };
    [120, 60].into_iter().find(|r| *r <= fps && needs(*r) <= bitrate as f64).unwrap_or(30.min(fps))
}

fn shrink(size: (u32, u32), max: (u32, u32)) -> (u32, u32) {
    if size.0 <= max.0 && size.1 <= max.1 {
        return ((size.0 & !1).max(64), (size.1 & !1).max(64));
    }
    let r = fit(size.0, size.1, max.0, max.1);
    (((r.right - r.left) as u32).max(64), ((r.bottom - r.top) as u32).max(64))
}

impl Engine {
    fn new(shared: Arc<Shared>, source: Source, grab: Grabber, max: (u32, u32), fps: u32, software: bool) -> Engine {
        let e = Engine { shared, source, grab, max, fps, software, tiers: [None, None, None], small: (false, Instant::now()), failures: 0, logged: Instant::now(), busy: false, missed: (Instant::now(), 0) };
        e.announce("");
        e
    }

    fn out_size(&self, tier: u8) -> (u32, u32) {
        shrink(self.grab.size, if tier == MAIN || (tier == PROMPT && !self.small.0) { self.max } else { (self.max.0.min(1920), self.max.1.min(1080)) })
    }

    fn announce(&self, encoder: &str) {
        let size = self.out_size(MAIN);
        self.shared.ceiling.store(best_bitrate(size, self.fps) as u64, Relaxed);
        *self.shared.info.lock().unwrap() = json!({ "width": size.0, "height": size.1, "fps": self.fps, "encoder": encoder });
    }

    fn open_tier(&mut self, t: u8) -> Result<()> {
        self.close_tier(t);
        let (gpu, size): (Gpu, _) = (self.grab.gpu.clone(), self.out_size(t));
        // The first picture is the largest: size it for the slowest link that will carry it.
        let slowest = self.shared.live().iter().filter(|(_, p)| p.tier.load(Relaxed) == t).map(|(_, p)| p.estimate.load(Relaxed)).min();
        let bitrate = (slowest.unwrap_or(4_000_000) * 7 / 10).clamp(1_000_000, self.shared.ceiling.load(Relaxed)) as u32;
        let settings = Settings { size, fps: self.fps, bitrate, force_software: self.software || self.failures > 2, fast: self.busy || t != MAIN, prompt: t == PROMPT };
        let shared = self.shared.clone();
        let alive = Arc::new(AtomicU64::new(shared.base.elapsed().as_millis() as u64));
        let out = alive.clone();
        crate::log::line(&format!("encoder {t}: {}x{} {} fps {:.1} Mbps", size.0, size.1, self.fps, bitrate as f64 / 1e6));
        let encoder = Encoder::new(&gpu, settings, move |f| {
            out.store(shared.base.elapsed().as_millis() as u64, Relaxed);
            let f = Arc::new(f);
            for (_, p) in shared.live() {
                if p.tier.load(Relaxed) == t {
                    let _ = p.tx.send(Cmd::Video(t, f.clone()));
                }
            }
        })?;
        crate::log::line(&format!("encoder {t} is {} (hardware {})", encoder.name, encoder.hardware));
        if t == MAIN {
            self.announce(&encoder.name);
        }
        let ring = (0..8).map(|_| gpu.texture(size.0, size.1, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET)).collect::<Result<_>>()?;
        let scaler = Scaler::new(&gpu, self.grab.size, size, true)?;
        let now = Instant::now();
        self.tiers[t as usize] = Some(Tier { encoder, alive, scaler, ring, n: 0, bitrate, rate: self.fps, last_frame: now - Duration::from_secs(1), last_key: now, last_used: now, opened: now });
        Ok(())
    }

    /// Stopping a stuck encoder can take forever, so it happens elsewhere.
    fn close_tier(&mut self, t: u8) {
        if let Some(old) = self.tiers[t as usize].take() {
            let old = crate::gpu::Shared(old);
            std::thread::spawn(move || {
                let old = old;
                unsafe {
                    let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
                }
                drop(old);
            });
        }
    }

    /// The graphics driver restarted, the screen changed hands...: open everything again.
    fn reopen(&mut self, why: anyhow::Error) -> Result<()> {
        crate::log::line(&format!("reopening capture: {why:#}"));
        TIERS.into_iter().for_each(|t| self.close_tier(t));
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            match Grabber::open(&self.source) {
                Ok(g) => {
                    self.grab = g;
                    if let Some(m) = self.shared.mirror.lock().unwrap().as_mut() {
                        m.reset();
                    }
                    self.announce("");
                    return Ok(());
                }
                Err(e) if Instant::now() > end || self.shared.stop.load(Relaxed) => return Err(e),
                Err(_) => std::thread::sleep(Duration::from_millis(300)),
            }
        }
    }

    fn mirror(&self, new: bool) {
        if let Some(m) = self.shared.mirror.lock().unwrap().as_mut() {
            m.draw(&self.grab.gpu, self.grab.canvas(), self.grab.size, new);
        }
    }

    fn run(mut self) -> Result<()> {
        let mut pace = Pace::new(self.fps);
        let mut last_sent = Instant::now() - Duration::from_secs(1);
        let mut last_control = last_sent;
        let mut trends: HashMap<String, (Instant, Instant)> = HashMap::new();
        let mut resized: Option<Instant> = None;
        let wait = Duration::from_secs_f64(0.9 / self.fps as f64);
        while !self.shared.stop.load(Relaxed) {
            let live = self.shared.live();
            if live.is_empty() {
                // Nobody is watching: cost nothing.
                TIERS.into_iter().for_each(|t| self.close_tier(t));
                if self.shared.mirror.lock().unwrap().as_ref().is_some_and(|m| m.visible()) {
                    pace.wait();
                    match self.grab.next(wait) {
                        Ok(Grab::Closed) => return Ok(()),
                        Ok(g) => self.mirror(matches!(g, Grab::New)),
                        Err(e) => self.reopen(e)?,
                    }
                    continue;
                }
                std::thread::sleep(Duration::from_millis(30));
                if last_control.elapsed() > Duration::from_millis(500) {
                    last_control = Instant::now();
                    match self.grab.next(Duration::ZERO) {
                        Ok(Grab::Closed) => return Ok(()),
                        Ok(_) => {}
                        Err(e) => self.reopen(e)?,
                    }
                }
                continue;
            }
            pace.wait();
            let changed = match self.grab.next(wait) {
                Ok(Grab::Closed) => return Ok(()),
                Ok(Grab::New) => true,
                Ok(Grab::Same) => false,
                Err(e) => {
                    self.reopen(e)?;
                    continue;
                }
            };
            self.mirror(changed);
            let at = Instant::now();
            if last_control.elapsed() > Duration::from_millis(200) {
                last_control = at;
                self.control(&live, &mut trends);
            }
            // A still screen is refreshed 10 times a second, which also sharpens it to full quality.
            let refresh = last_sent.elapsed() > Duration::from_millis(100);
            let wanted = self.shared.want_key.iter().any(|k| k.load(Relaxed));
            if !changed && !refresh && !wanted {
                continue;
            }
            last_sent = at;
            for t in TIERS {
                if !live.iter().any(|(_, p)| p.tier.load(Relaxed) == t) {
                    if self.tiers[t as usize].as_ref().is_some_and(|x| x.last_used.elapsed() > Duration::from_secs(10)) {
                        self.close_tier(t);
                    }
                    continue;
                }
                let size = self.out_size(t);
                // Pictures go in at least 10 times a second; if none come out the driver is stuck.
                let silent = self.shared.base.elapsed().as_millis() as u64;
                if self.tiers[t as usize].as_ref().is_some_and(|x| silent > x.alive.load(Relaxed) + 1500) {
                    crate::log::line("encoder went silent, reopening");
                    self.failures += 1;
                    self.close_tier(t);
                    self.shared.want_key[t as usize].store(true, Relaxed);
                }
                let stale = self.tiers[t as usize].as_ref().is_none_or(|x| x.scaler.output != size);
                // While a window is being resized keep the old stream size and letterbox.
                if stale && (self.tiers[t as usize].is_none() || resized.get_or_insert(at).elapsed() > Duration::from_millis(400)) {
                    resized = None;
                    if let Err(e) = self.open_tier(t) {
                        crate::log::line(&format!("encoder {t} did not open: {e:#}"));
                        self.failures += 1;
                        if self.failures > 6 {
                            return Err(e);
                        }
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                }
                let (input, gpu) = (self.grab.size, self.grab.gpu.clone());
                let x = self.tiers[t as usize].as_mut().unwrap();
                if x.scaler.input != input {
                    x.scaler = Scaler::new(&gpu, input, x.scaler.output, true)?;
                }
                x.last_used = at;
                if x.opened.elapsed() > Duration::from_secs(20) {
                    self.failures = 0; // it works: earlier trouble no longer counts
                }
                if self.shared.want_key[t as usize].load(Relaxed) && x.last_key.elapsed() > Duration::from_millis(400) {
                    self.shared.want_key[t as usize].store(false, Relaxed);
                    x.last_key = at;
                    x.encoder.keyframe();
                }
                if x.rate < self.fps && at - x.last_frame < Duration::from_secs_f64(1.0 / x.rate as f64 - 0.4 / self.fps as f64) {
                    continue;
                }
                x.last_frame = at;
                x.n += 1;
                let target = &x.ring[x.n % x.ring.len()];
                x.scaler.run(self.grab.canvas(), 0, target)?;
                if !x.encoder.frame(target.clone(), at) {
                    // The driver reset or the card is out of encoder sessions.
                    crate::log::line("encoder died, reopening");
                    self.close_tier(t);
                    self.failures += 1;
                }
            }
        }
        Ok(())
    }

    /// Chooses each viewer's stream and what both encoders may spend.
    fn control(&mut self, live: &[(String, Arc<Peer>)], trends: &mut HashMap<String, (Instant, Instant)>) {
        let now = Instant::now();
        let (w, h) = self.out_size(MAIN);
        let ceiling = self.shared.ceiling.load(Relaxed);
        // Someone watching alone always gets exactly the size and rate that were chosen.
        let has_lite = live.iter().filter(|(_, p)| !p.prompt.load(Relaxed)).count() > 1;
        let _ = (w, h);
        let best = live.iter().map(|(_, p)| p.estimate.load(Relaxed)).max().unwrap_or(0).min(ceiling);
        for (id, p) in live {
            let e = p.estimate.load(Relaxed);
            let (good, bad) = trends.entry(id.clone()).or_insert((now, now));
            let weak = e < best * 3 / 10;
            if !weak {
                *good = now; // last time it could carry the full stream
            }
            if e < best / 2 {
                *bad = now; // last time it clearly could not
            }
            let tier = p.tier.load(Relaxed);
            let prompt = p.prompt.load(Relaxed);
            if prompt != (tier == PROMPT) {
                let new = if prompt { PROMPT } else { MAIN };
                p.tier.store(new, Relaxed);
                (*good, *bad) = (now, now);
                self.shared.want_key[new as usize].store(true, Relaxed);
            } else if tier == MAIN && has_lite && now - *good > Duration::from_secs(4) {
                p.tier.store(LITE, Relaxed);
                *bad = now;
                self.shared.want_key[LITE as usize].store(true, Relaxed);
            } else if tier == LITE && (!has_lite || now - *bad > Duration::from_secs(8)) {
                p.tier.store(MAIN, Relaxed);
                *good = now;
                self.shared.want_key[MAIN as usize].store(true, Relaxed);
            }
        }
        if now - self.logged > Duration::from_secs(5) {
            self.logged = now;
            for (_, p) in live {
                let x = self.tiers[p.tier.load(Relaxed) as usize].as_ref().map_or((0, 0), |x| (x.bitrate, x.rate));
                let line = format!(
                    "share: tier {} link {:.1} Mbps encoder {:.1} Mbps {} fps queued {} KB frames {}",
                    p.tier.load(Relaxed), p.estimate.load(Relaxed) as f64 / 1e6, x.0 as f64 / 1e6, x.1, p.backlog.load(Relaxed) / 1000, p.frames.load(Relaxed)
                );
                crate::log::line(&line);
            }
        }
        trends.retain(|id, _| live.iter().any(|(i, _)| i == id));
        if !self.busy
            && now - self.missed.0 > Duration::from_secs(2)
            && let Some(x) = &self.tiers[MAIN as usize]
        {
            let total = x.encoder.missed.load(Relaxed);
            let new = total.saturating_sub(self.missed.1);
            self.missed = (now, total);
            if new > self.fps as u64 / 5 {
                crate::log::line(&format!("graphics card busy: {new} pictures skipped in 2 s, compressing faster"));
                self.busy = true;
                self.close_tier(MAIN);
                self.shared.want_key[MAIN as usize].store(true, Relaxed);
            }
        }
        for t in TIERS {
            let Some(x) = &mut self.tiers[t as usize] else { continue };
            let slowest = live.iter().filter(|(_, p)| p.tier.load(Relaxed) == t).map(|(_, p)| p.estimate.load(Relaxed)).min();
            let Some(slowest) = slowest else { continue };
            let most = if t == LITE { 16_000_000 } else { ceiling as u32 };
            // What already waits for the connection has to fit as well: work it off within about a second.
            let queued = live.iter().filter(|(_, p)| p.tier.load(Relaxed) == t).map(|(_, p)| p.backlog.load(Relaxed) * 8).max().unwrap_or(0) as f64;
            // While measuring, filler tests the limit so that the picture does not have to.
            let measuring = live.iter().any(|(_, p)| p.tier.load(Relaxed) == t && p.measuring.load(Relaxed));
            let share = match (t == PROMPT, measuring) {
                (false, false) => 0.92,
                (false, true) => 0.75,
                (true, false) => 0.8,
                (true, true) => 0.6,
            };
            let spare = (queued - slowest as f64 * if t == PROMPT { 0.05 } else { 0.35 }).max(0.0);
            let target = ((slowest as f64 * share - spare).max(slowest as f64 * 0.5) as u32).saturating_sub(AUDIO_BPS).clamp(400_000, most);
            // Climb gently (this runs 5 times a second), so an optimistic estimate cannot cause a pile-up; fall at once.
            let target = target.min((x.bitrate as f64 * if target as f64 > x.bitrate as f64 * 1.3 { 1.2 } else { 1.02 }) as u32 + 10_000);
            if t == PROMPT {
                // Blurry in motion is worse than smaller: 1080p below about 10 Mbps for 2K60, back above 15.
                let (w, h) = (w.min(self.max.0) as f64, h.min(self.max.1) as f64);
                let bits = target as f64 / (w * h * self.fps as f64);
                if (bits < 0.045) == self.small.0 || (0.045..0.07).contains(&bits) {
                    self.small.1 = now;
                } else if now - self.small.1 > Duration::from_secs(if self.small.0 { 8 } else { 2 }) {
                    self.small = (!self.small.0, now);
                }
            }
            let rate = pick_rate(x.scaler.output, self.fps, x.rate, target);
            if target > x.bitrate || target < x.bitrate / 20 * 19 || rate != x.rate {
                (x.bitrate, x.rate) = (target, rate);
                // The encoder shares its budget over `fps` pictures: give the fewer ones the whole of it.
                x.encoder.bitrate((target as u64 * self.fps as u64 / rate as u64) as u32);
            }
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[test]
    fn sizes() {
        assert_eq!(shrink((2560, 1440), (1280, 720)), (1280, 720));
        assert_eq!(shrink((3440, 1440), (1280, 720)), (1280, 536));
        assert_eq!(shrink((1919, 1079), (3840, 2160)), (1918, 1078));
        assert_eq!(pick_rate((2560, 1440), 60, 60, 16_000_000), 60);
        assert_eq!(pick_rate((2560, 1440), 60, 60, 4_500_000), 60);
        assert_eq!(pick_rate((2560, 1440), 60, 60, 3_000_000), 30);
        assert_eq!(pick_rate((2560, 1440), 60, 30, 4_500_000), 30); // not back and forth
        assert_eq!(pick_rate((2560, 1440), 60, 30, 6_500_000), 60);
        assert_eq!(pick_rate((1920, 1080), 120, 120, 10_000_000), 120);
        assert_eq!(best_bitrate((2560, 1440), 60) / 1_000_000, 44);
    }
}
