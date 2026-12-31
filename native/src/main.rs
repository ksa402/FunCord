#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::{Value, json};
use funcord_core::capture::Source;
use funcord_core::present::{Place, Surface};
use funcord_core::settings::{self, Friend, Settings};
use funcord_core::{Ui, host, log, net, party, people, relay, secure, signal, sources, vault, viewer};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

mod page;
mod update;

struct App {
    settings: Mutex<Settings>,
    host: Mutex<Option<host::Host>>,
    viewer: Mutex<Option<viewer::Viewer>>,
    volume: Arc<AtomicU32>,
    surface: OnceLock<Surface>,
    /// Height of the control bar over the video, or -1 while no video is shown.
    bar: AtomicI32,
    top: AtomicI32,
    ui: Ui,
    /// Wakes the task that keeps the account.
    changed: Arc<tokio::sync::Notify>,
    /// Another computer of this person kept something new.
    look: AtomicBool,
    people: Mutex<Option<people::People>>,
    /// Gives up signing in.
    signing: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Where this person's picture has been put already: server and key.
    faces: Mutex<HashSet<(String, String)>>,
    room: Mutex<Option<Inside>>,
    /// The saved rooms, looked at from outside, by code.
    watches: Mutex<HashMap<String, party::Watch>>,
    /// The room to return to after the page died and was started again.
    back: Mutex<Option<String>>,
    deaths: Mutex<Vec<std::time::Instant>>,
}

/// One of the others' screens in a room.
struct Tile {
    viewer: Option<viewer::Viewer>,
    surface: Surface,
    volume: Arc<AtomicU32>,
}

/// Everything that lives as long as the stay in a room.
struct Inside {
    party: party::Party,
    code: String,
    tiles: HashMap<u32, Tile>,
    bridges: HashMap<String, relay::Bridge>,
}

type Reply<T> = Result<T, String>;

impl App {
    fn name(&self) -> String {
        let n = self.settings.lock().unwrap().name.clone();
        if n.is_empty() { "صاحبك".into() } else { n }
    }
    fn edit(&self, f: impl FnOnce(&mut Settings)) {
        let mut s = self.settings.lock().unwrap();
        f(&mut s);
        settings::save(&s);
        self.changed.notify_one();
    }
    /// Looks at every saved room, and at no other.
    fn watch_rooms(&self) {
        let _runtime = tauri::async_runtime::handle().inner().enter();
        let s = self.settings.lock().unwrap().clone();
        let mut watches = self.watches.lock().unwrap();
        watches.retain(|code, _| s.rooms.iter().any(|r| r.code == *code));
        for r in s.rooms.iter().take(40) {
            watches.entry(r.code.clone()).or_insert_with(|| {
                let passport = secure::passport(&s.device, &secure::Room::party(&r.code));
                party::Watch::start(secure::server(&r.code), r.code.clone(), passport, card(&s, &r.code), self.ui.clone())
            });
        }
    }
}

/// What this person shows in one room: the name, and the secret that opens the picture unless it is hidden there.
fn card(s: &Settings, code: &str) -> Value {
    json!({ "name": s.name, "handle": if s.session.is_empty() { "" } else { &s.handle }, "face": if s.hidden.iter().any(|h| h == code) { "" } else { &s.face_key } })
}

impl App {
    /// Name or picture changed: everyone who sees this person hears of it.
    fn show_me(&self) {
        let s = self.settings.lock().unwrap().clone();
        for (code, w) in self.watches.lock().unwrap().iter() {
            w.rename(card(&s, code));
        }
    }
    /// The picture is kept on every server where one of the rooms lives, and on no other.
    fn publish_face(&self, app: &AppHandle) {
        let s = self.settings.lock().unwrap().clone();
        if s.face.is_empty() {
            return;
        }
        let mut servers: HashSet<String> = s.rooms.iter().filter(|r| !s.hidden.contains(&r.code)).map(|r| secure::server(&r.code)).collect();
        if !s.session.is_empty() {
            servers.insert(home(&s)); // friends look for it there
        }
        for server in servers {
            let done = (server, s.face_key.clone());
            if !self.faces.lock().unwrap().insert(done.clone()) {
                continue;
            }
            let (app, face) = (app.clone(), s.face.clone());
            tauri::async_runtime::spawn(async move {
                if !vault::put_face(&done.0, &done.1, &face).await {
                    app.state::<App>().faces.lock().unwrap().remove(&done);
                }
            });
        }
    }
}

/// Keeps the account the same here and on the server, for as long as the program runs.
async fn keep_account(app: AppHandle) {
    let state = app.state::<App>();
    let mut first = true;
    loop {
        if !first {
            state.changed.notified().await;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await; // several changes, one trip
        }
        let s = state.settings.lock().unwrap().clone();
        let news = vault::mark(&s) != s.synced_mark;
        let look = state.look.load(Relaxed) && state.room.lock().unwrap().is_none();
        if s.name.is_empty() || (!first && !news && !look) {
            first = false;
            continue;
        }
        state.look.store(false, Relaxed);
        let answer = if !news { vault::get_account(&secure::on_server(&s.account, &s.server)).await } else { vault::put_account(&s).await };
        first = false;
        if keep(&app, &s, news, answer) {
            state.changed.notify_one();
        } else if state.settings.lock().unwrap().synced_mark != vault::mark(&s) && state.room.lock().unwrap().is_none() {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            state.changed.notify_one();
        }
    }
}

/// What the server answered about the account. True: there is more to do at once.
fn keep(app: &AppHandle, s: &Settings, news: bool, answer: vault::Kept) -> bool {
    let state = app.state::<App>();
    let mut now = state.settings.lock().unwrap();
    if now.account != s.account {
        return false; // signed in to another one meanwhile
    }
    match answer {
        vault::Kept::Saved(at) => {
            (now.synced, now.synced_mark) = (at, vault::mark(s));
            settings::save(&now);
            drop(now);
            state.tell(json!({ "t": "kept" }));
            false
        }
        vault::Kept::Newer(v, at) if at > now.synced => {
            // Not while in a room: who one is there must not change underneath.
            if state.room.lock().unwrap().is_some() {
                state.look.store(true, Relaxed);
                return false;
            }
            if !vault::adopt(&mut now, &v, news) {
                return false;
            }
            now.synced = at;
            if !news {
                now.synced_mark = vault::mark(&now);
            }
            settings::save(&now);
            drop(now);
            state.watches.lock().unwrap().clear();
            state.watch_rooms();
            state.publish_face(app);
            (state.ui)("account", Value::Null);
            news
        }
        vault::Kept::Newer(..) => false,
        vault::Kept::Empty => {
            (now.synced, now.synced_mark) = (0, String::new());
            true
        }
        vault::Kept::Failed => {
            log::line("account not kept yet");
            false
        }
    }
}

/// `face`: a new picture, "" to have none, nothing to keep the one there is.
#[tauri::command]
fn set_profile(handle: AppHandle, app: State<App>, name: String, face: Option<String>) -> Reply<()> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(32).collect();
    if name.is_empty() || face.as_ref().is_some_and(|f| !f.is_empty() && !vault::is_face(f)) {
        return Err("bad".into());
    }
    app.edit(|s| {
        s.name = name;
        if let Some(f) = face.filter(|f| *f != s.face) {
            s.face_key = if f.is_empty() { String::new() } else { secure::random_hex()[..32].into() };
            s.face = f;
        }
        s.untold = !s.session.is_empty();
    });
    app.tell_me();
    app.show_me();
    app.publish_face(&handle);
    Ok(())
}

/// Shows the picture in this room, or not.
#[tauri::command]
fn room_face(handle: AppHandle, app: State<App>, code: String, show: bool) {
    app.edit(|s| {
        s.hidden.retain(|h| *h != code);
        if !show {
            s.hidden.push(code);
        }
    });
    app.show_me();
    app.publish_face(&handle);
}

/// Someone's picture, from the server of the room where they showed it.
#[tauri::command]
async fn face(app: State<'_, App>, key: String, code: String) -> Reply<Option<String>> {
    if !vault::is_face_key(&key) {
        return Ok(None);
    }
    // Friends keep theirs on the server where one signed in.
    let server = if code.is_empty() { home(&app.settings.lock().unwrap()) } else { secure::server(&code) };
    Ok(vault::get_face(&server, &key).await)
}

// ---- Google, the username and friends ----

/// The server where this person signs in.
fn home(s: &Settings) -> String {
    secure::server(&format!("@{}", s.server))
}

impl App {
    /// Nothing that a restart would interrupt.
    pub(crate) fn idle(&self) -> bool {
        self.room.lock().unwrap().is_none() && self.host.lock().unwrap().is_none() && self.viewer.lock().unwrap().is_none() && self.signing.lock().unwrap().is_none()
    }
    fn asker(&self) -> Option<people::Asker> {
        self.people.lock().unwrap().as_ref().map(|p| p.asker())
    }
    async fn ask(&self, question: Value) -> Reply<Value> {
        let asker = self.asker().ok_or("out")?;
        asker.ask(question).await.ok_or("silent".into())
    }
    /// Says something that needs no answer.
    fn tell(&self, m: Value) {
        if let Some(a) = self.asker() {
            tauri::async_runtime::spawn(async move { a.ask(m).await });
        }
    }
    /// Sealed for a friend; None when that cannot be.
    fn for_mate(&self, kind: &str, uid: &str, v: &Value) -> Option<String> {
        self.people.lock().unwrap().as_ref()?.known.lock().unwrap().seal(kind, uid, v)
    }
    /// The name and picture friends see.
    fn tell_me(&self) {
        let s = self.settings.lock().unwrap();
        if !s.session.is_empty() && !s.name.is_empty() {
            let m = json!({ "t": "me", "name": s.name, "face": s.face_key });
            drop(s);
            self.tell(m);
        }
    }
    /// Keeps the connection that friends and this person's other computers rely on.
    fn meet_people(&self, app: &AppHandle) {
        let _runtime = tauri::async_runtime::handle().inner().enter();
        let s = self.settings.lock().unwrap().clone();
        let handle = app.clone();
        let now = (!s.session.is_empty()).then(|| people::People::start(&home(&s), &s.session, &s.account, self.ui.clone(), move |m| people_said(&handle, m)));
        let old = std::mem::replace(&mut *self.people.lock().unwrap(), now);
        drop(old);
    }
}

fn people_said(app: &AppHandle, m: &Value) {
    let state = app.state::<App>();
    match m["t"].as_str() {
        None => {
            // Signed out elsewhere, or not seen for a year. What is on this computer stays.
            state.edit(|s| s.session.clear());
            (state.ui)("signed-out", Value::Null);
        }
        Some("hello" | "me") => {
            let you = &m["you"];
            let mut s = state.settings.lock().unwrap();
            s.handle = you["handle"].as_str().unwrap_or("").into();
            let same = you["name"] == s.name.as_str() && you["face"] == s.face_key.as_str();
            let mine = !s.name.is_empty() && s.untold;
            let public = secure::pair_public(&s.account);
            if same {
                s.untold = false;
            }
            settings::save(&s);
            drop(s);
            if m["t"] == "hello" && you["pub"] != public.as_str() {
                state.tell(json!({ "t": "me", "pub": public }));
            }
            if m["t"] == "hello" && !same && mine {
                state.tell_me();
            }
            if m["t"] == "hello" || !same {
                state.look.store(true, Relaxed);
                state.changed.notify_one();
            }
            (state.ui)("account", Value::Null);
        }
        Some("kept") => {
            state.look.store(true, Relaxed);
            state.changed.notify_one();
        }
        _ => {}
    }
}

/// Whether one can sign in with Google here; null while the server is silent.
#[tauri::command]
async fn google_ready(app: State<'_, App>) -> Reply<Option<bool>> {
    let server = home(&app.settings.lock().unwrap());
    Ok(people::ready(&server).await)
}

#[tauri::command]
async fn google_in(handle: AppHandle, app: State<'_, App>, window: tauri::WebviewWindow) -> Reply<()> {
    if app.room.lock().unwrap().is_some() {
        return Err("room".into());
    }
    let (stop, stopped) = tokio::sync::oneshot::channel();
    *app.signing.lock().unwrap() = Some(stop); // an earlier attempt ends here
    let (server, lang) = { let s = app.settings.lock().unwrap(); (home(&s), s.lang.clone()) };
    let open = |a: &str| {
        #[cfg(feature = "testing")]
        if let Ok(file) = std::env::var("FUNCORD_OPEN") {
            let _ = std::fs::write(file, a);
            return;
        }
        people::browse(a)
    };
    let new = tokio::select! {
        r = people::sign_in(&server, &lang, open) => r?,
        _ = stopped => return Err("stopped".into()),
    };
    become_person(&app, &new).await?;
    app.watches.lock().unwrap().clear();
    app.watch_rooms();
    app.publish_face(&handle);
    app.meet_people(&handle);
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}
#[tauri::command]
fn google_stop(app: State<App>) {
    app.signing.lock().unwrap().take();
}

/// Brings the person's own things to this computer, or this computer's to a person who is new.
async fn become_person(app: &App, new: &Value) -> Reply<()> {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    let session = text(&new["token"]);
    let mut s = app.settings.lock().unwrap().clone();
    let server = home(&s);
    // One question over a connection of its own: the standing one starts once everything is in place.
    let said = people::People::start(&server, &session, "", Arc::new(|_, _| {}), |_| {});
    let key = text(&said.asker().ask(json!({ "t": "vault", "key": secure::clean_key(&s.account) })).await.ok_or("silent")?["key"]);
    if !secure::is_key(&key) {
        return Err("no".into());
    }
    if key != secure::clean_key(&s.account) {
        let mut got = vault::Kept::Failed;
        for _ in 0..3 {
            got = vault::get_account(&secure::on_server(&key, &s.server)).await;
            if !matches!(got, vault::Kept::Failed) {
                break;
            }
        }
        s.account = key;
        (s.synced, s.synced_mark) = (0, String::new());
        match got {
            // Rooms already here come along; who one is comes from the account.
            vault::Kept::Newer(v, at) => {
                let mut theirs = s.clone();
                if !vault::adopt(&mut theirs, &v, false) || !vault::adopt(&mut s, &v, true) {
                    return Err("no".into());
                }
                (s.name, s.face, s.face_key, s.synced) = (theirs.name, theirs.face, theirs.face_key, at);
            }
            vault::Kept::Failed => return Err("silent".into()),
            _ => {}
        }
    }
    let (name, picture) = (text(&new["you"]["name"]), text(&new["picture"]));
    if s.name.is_empty() {
        s.name = name;
        if s.face.is_empty() && vault::is_face(&picture) {
            (s.face, s.face_key) = (picture, secure::random_hex()[..32].into());
        }
    }
    (s.session, s.handle, s.untold) = (session, text(&new["you"]["handle"]), true);
    app.edit(|now| *now = s);
    Ok(())
}

/// Leaves this computer as if new. Errors: silent (what is new here could not be kept yet), room.
#[tauri::command]
async fn google_out(app: State<'_, App>) -> Reply<()> {
    if app.room.lock().unwrap().is_some() {
        return Err("room".into());
    }
    for turn in 0.. {
        let mut s = app.settings.lock().unwrap().clone();
        if vault::mark(&s) == s.synced_mark {
            break;
        }
        match vault::put_account(&s).await {
            vault::Kept::Saved(_) => break,
            vault::Kept::Newer(v, at) if turn < 3 && vault::adopt(&mut s, &v, true) => {
                s.synced = at;
                app.edit(|now| *now = s);
            }
            vault::Kept::Empty if turn < 3 => app.edit(|s| (s.synced, s.synced_mark) = (0, String::new())),
            _ => return Err("silent".into()),
        }
    }
    let _ = app.ask(json!({ "t": "out" })).await;
    app.people.lock().unwrap().take();
    app.edit(|s| {
        let old = std::mem::take(s);
        (s.theme, s.lang, s.quality, s.audio, s.no_voice, s.server) = (old.theme, old.lang, old.quality, old.audio, old.no_voice, old.server);
    });
    app.watches.lock().unwrap().clear();
    Ok(())
}

/// Username and requests. The answer says why not: taken, bad, nobody, self, already, many.
#[tauri::command]
async fn people_ask(app: State<'_, App>, what: String, value: String) -> Reply<Value> {
    let question = match what.as_str() {
        "handle" => json!({ "t": "me", "handle": value }),
        "free" | "ask" => json!({ "t": what, "handle": value }),
        "accept" | "drop" => json!({ "t": what, "uid": value }),
        _ => return Err("bad".into()),
    };
    let answer = app.ask(question).await?;
    if what == "handle" && answer["ok"] == true {
        app.edit(|s| s.handle = value);
    }
    Ok(answer)
}
/// A letter to a friend. The answer says why not: friend, old (their program), quiet (they want none), fast, day.
#[tauri::command]
async fn mate_write(app: State<'_, App>, uid: String, key: String, text: String) -> Reply<Value> {
    let (name, face) = { let s = app.settings.lock().unwrap(); (s.name.clone(), s.face_key.clone()) };
    let v = json!({ "name": name, "face": face, "text": text.chars().take(2000).collect::<String>() });
    match app.for_mate("letter", &uid, &v) {
        Some(d) => app.ask(json!({ "t": "letter", "uid": uid, "k": key, "d": d })).await,
        None => Ok(json!({ "ok": false, "why": "old" })),
    }
}
/// A page of what was written with a friend; it comes as news of a chat.
#[tauri::command]
async fn mate_letters(app: State<'_, App>, uid: String, before: Option<i64>) -> Reply<()> {
    let page = app.ask(json!({ "t": "letter-get", "uid": uid, "before": before })).await?;
    let log = app.people.lock().unwrap().as_ref().filter(|_| page["ok"] == true).map(|p| p.known.lock().unwrap().letters(&uid, before, &page));
    if let Some(log) = log {
        (app.ui)("chat", log);
    }
    Ok(())
}
#[tauri::command]
async fn mate_drop(app: State<'_, App>, uid: String, n: i64) -> Reply<Value> {
    app.ask(json!({ "t": "letter-drop", "uid": uid, "at": n })).await
}
/// Tells a friend that somebody calls, or the answer to it.
#[tauri::command]
async fn mate_ring(app: State<'_, App>, uid: String, v: Value) -> Reply<Value> {
    match app.for_mate("ring", &uid, &v) {
        Some(d) => app.ask(json!({ "t": "ring", "uid": uid, "d": d })).await,
        None => Ok(json!({ "ok": false, "why": "old" })),
    }
}
/// Letters only from those one wrote to.
#[tauri::command]
async fn mate_quiet(app: State<'_, App>, on: bool) -> Reply<Value> {
    app.ask(json!({ "t": "me", "quiet": on })).await
}
/// The same as `mate_ring`, to a member of a server.
#[tauri::command]
fn member_ring(app: State<App>, code: String, pid: String, v: Value) {
    if let Some(w) = app.watches.lock().unwrap().get(&code) {
        w.ring(pid, v);
    }
}
/// Somebody calls while the window may lie behind others: its button in the taskbar shows it.
#[tauri::command]
fn call_light(window: tauri::WebviewWindow, on: bool) {
    let _ = window.request_user_attention(on.then_some(tauri::UserAttentionType::Critical));
}
#[tauri::command]
fn people_now(app: State<App>) -> Value {
    app.people.lock().unwrap().as_ref().map(|p| p.known.lock().unwrap().show()).unwrap_or(json!({ "handle": "", "uid": null, "quiet": false, "turn": 0, "list": [], "connected": false }))
}

/// Asked for by the user only, to open the account elsewhere.
#[tauri::command]
fn account_key(app: State<App>) -> String {
    let s = app.settings.lock().unwrap();
    secure::invite(&secure::on_server(&s.account, &s.server))
}

/// A room's code, as it is sent to others.
#[tauri::command]
fn invite(code: String) -> String {
    secure::invite(&code)
}

/// How to set up a server, in the browser.
#[tauri::command]
fn open_guide(app: State<App>) {
    let page = if app.settings.lock().unwrap().lang == "en" { "docs/self-hosting.md" } else { "docs/self-hosting.ar.md" };
    people::browse(&format!("{}/blob/main/{page}", env!("CARGO_PKG_REPOSITORY")));
}

/// Becomes the person this key belongs to.
#[tauri::command]
async fn account_use(handle: AppHandle, app: State<'_, App>, key: String) -> Reply<()> {
    if !secure::is_key(&key) {
        return Err("key".into());
    }
    let key = secure::format_code(&key);
    let (v, at) = match vault::get_account(&key).await {
        vault::Kept::Newer(v, at) => (v, at),
        vault::Kept::Empty => return Err("unknown".into()),
        _ => return Err("silent".into()),
    };
    if app.room.lock().unwrap().is_some() {
        return Err("room".into());
    }
    let mut new = app.settings.lock().unwrap().clone();
    if !vault::adopt(&mut new, &v, false) {
        return Err("unknown".into());
    }
    new.account = secure::format_code(&secure::clean_code(&key));
    match key.split_once('@') {
        Some((_, host)) => new.server = host.into(),
        None if !new.usual.is_empty() => new.server.clear(),
        None => {}
    }
    (new.synced, new.synced_mark) = (at, vault::mark(&new));
    app.edit(|s| *s = new);
    settings::know_server(&app.settings.lock().unwrap());
    app.watches.lock().unwrap().clear();
    app.watch_rooms();
    app.publish_face(&handle);
    Ok(())
}

#[tauri::command]
fn set_lang(app: State<App>, lang: String) {
    if ["ar", "en"].contains(&lang.as_str()) {
        app.edit(|s| s.lang = lang);
    }
}

/// The window has no frame of Windows' own: the page draws it and asks for this. Returns whether it is maximized.
#[tauri::command]
fn window_do(window: tauri::WebviewWindow, what: String) -> bool {
    let max = window.is_maximized().unwrap_or(false);
    let _ = match what.as_str() {
        "drag" => window.start_dragging(),
        "small" => window.minimize(),
        "large" => if max { window.unmaximize() } else { window.maximize() },
        "close" => window.close(),
        _ => Ok(()),
    };
    max
}

/// What the interface may know: never the tokens.
#[tauri::command]
fn state(app: State<App>) -> Value {
    let s = app.settings.lock().unwrap();
    json!({ "name": s.name, "code": secure::on_server(&s.code, &s.server), "server": s.server, "homeless": s.server.is_empty() && s.usual.is_empty(), "version": env!("CARGO_PKG_VERSION"), "usual": s.usual, "friends": s.friends, "quality": s.quality, "audio": s.audio, "noVoice": s.no_voice, "rooms": s.rooms, "face": s.face, "faceKey": s.face_key, "hidden": s.hidden, "signed": !s.session.is_empty(), "handle": s.handle })
}

/// Uses someone's own server from now on, once it answers as one. Empty: back to the usual one.
#[tauri::command]
async fn set_server(handle: AppHandle, app: State<'_, App>, address: String) -> Reply<()> {
    let mut host = String::new();
    if !address.trim().is_empty() {
        host = secure::host_of(&address).ok_or("address")?;
        let url = format!("{}/room/{}/viewer", secure::server(&format!("@{host}")), secure::random_hex());
        let mut signal = signal::Signal::connect(url, "shoof1".into());
        match tokio::time::timeout(std::time::Duration::from_secs(8), signal.rx.recv()).await {
            Ok(Some(signal::Incoming::Message(m))) if m["t"] == "welcome" => {}
            _ => return Err("silent".into()),
        }
    }
    app.edit(|s| {
        if s.server != host {
            (s.session, s.handle) = Default::default(); // every server has people of its own
        }
        s.server = host;
        (s.synced, s.synced_mark) = (0, String::new()); // the account moves along
        settings::know_server(s);
    });
    app.watches.lock().unwrap().clear();
    app.watch_rooms();
    app.meet_people(&handle);
    Ok(())
}

/// The window's own colours: background and title bar.
fn colours(theme: &str) -> (tauri::window::Color, tauri::Theme) {
    match theme {
        "black" => (tauri::window::Color(0, 0, 0, 255), tauri::Theme::Dark),
        "light" => (tauri::window::Color(228, 231, 237, 255), tauri::Theme::Light),
        _ => (tauri::window::Color(22, 23, 27, 255), tauri::Theme::Dark),
    }
}

#[tauri::command]
fn set_theme(app: State<App>, window: tauri::WebviewWindow, theme: String) {
    if !["dark", "black", "light"].contains(&theme.as_str()) {
        return;
    }
    let (back, bar) = colours(&theme);
    let _ = window.set_background_color(Some(back));
    let _ = window.set_theme(Some(bar));
    app.edit(|s| s.theme = theme);
}

#[tauri::command]
fn new_code(app: State<App>) {
    app.edit(|s| {
        s.code = secure::new_code();
        s.token = secure::random_hex();
    });
}

#[tauri::command]
fn forget_friend(app: State<App>, code: String) {
    app.edit(|s| s.friends.retain(|f| f.code != code));
}

#[tauri::command]
fn remember_friend(app: State<App>, code: String, name: String) {
    let code = secure::format_code(&code);
    app.edit(|s| match s.friends.iter_mut().find(|f| f.code == code) {
        Some(f) => f.name = name,
        None => s.friends.insert(0, Friend { code, name }),
    });
}

#[tauri::command(async)]
fn list_sources() -> Vec<Value> {
    sources::list()
}
/// The small picture of one of them. Slow for some programs, so each is asked for by itself.
#[tauri::command]
async fn source_picture(id: String) -> String {
    tauri::async_runtime::spawn_blocking(move || sources::image(&id)).await.unwrap_or_default()
}

#[tauri::command(async)]
fn host_start(app: State<App>, source: String, quality: String, audio: bool, no_voice: bool, room: bool, second: String) -> Reply<String> {
    let how = How { quality, audio, no_voice, room, second };
    #[cfg(feature = "testing")]
    let source = std::env::var("FUNCORD_SOURCE").unwrap_or(source);
    let _runtime = tauri::async_runtime::handle().inner().enter();
    let picked = if let Some(name) = source.strip_prefix("monitor:") {
        Source::Monitor(name.into())
    } else {
        #[cfg(feature = "testing")]
        if let Some((w, h)) = source.strip_prefix("test:").and_then(|s| s.split_once('x')) {
            return start(app, Source::Test(w.parse().unwrap(), h.parse().unwrap()), how);
        }
        Source::Window(source.strip_prefix("window:").and_then(|h| h.parse().ok()).ok_or("bad source")?)
    };
    start(app, picked, how)
}

struct How {
    quality: String,
    audio: bool,
    no_voice: bool,
    room: bool,
    /// Set when the same account shares from another device too: this one then needs a name of its own.
    second: String,
}

fn start(app: State<App>, source: Source, how: How) -> Reply<String> {
    let (max_size, fps) = match how.quality.as_str() {
        "native120" => ((3840, 2160), 120),
        "1440p60" => ((2560, 1440), 60),
        "1080p60" => ((1920, 1080), 60),
        _ => ((3840, 2160), 60),
    };
    let mut slot = app.host.lock().unwrap();
    *slot = None;
    let name = app.name();
    let (audio, no_voice) = (how.audio, how.no_voice);
    app.edit(|s| (s.quality, s.audio, s.no_voice) = (how.quality, audio, no_voice));
    let mut s = app.settings.lock().unwrap().clone();
    let mut server = secure::server(&secure::on_server(&s.code, &s.server));
    if how.room {
        let code = app.room.lock().unwrap().as_ref().ok_or("no room")?.code.clone();
        (s.code, s.token) = secure::share_code(&format!("{}{}", s.device, how.second), &secure::Room::party(&code));
        server = secure::server(&code);
    }
    let shared = s.code.clone();
    let options = host::Options {
        signal_url: server,
        code: s.code,
        token: s.token,
        name,
        source,
        max_size,
        fps,
        audio,
        room: how.room,
        no_voice,
        force_software: false,
    };
    *slot = Some(host::Host::start(options, app.ui.clone()).map_err(|e| {
        log::line(&format!("sharing did not start: {e:#}"));
        format!("{e:#}")
    })?);
    Ok(shared)
}

#[tauri::command(async)]
fn host_stop(app: State<App>) {
    let old = app.host.lock().unwrap().take();
    drop(old);
}

// Commands that touch the engine run off the window's thread: the video surface may need that thread to finish.
#[tauri::command(async)]
fn host_status(app: State<App>) -> Option<Value> {
    let mut v = app.host.lock().unwrap().as_ref()?.status();
    for p in v["viewers"].as_array_mut()? {
        p.as_object_mut()?.remove("proof");
    }
    Some(v)
}

#[tauri::command(async)]
fn host_kick(app: State<App>, id: String) {
    let host = app.host.lock().unwrap();
    let Some(h) = host.as_ref() else { return };
    h.kick(&id);
}

#[tauri::command(async)]
fn view_start(app: State<App>, code: String, fast: bool) -> Reply<()> {
    if !secure::is_code(&code) {
        return Err("code".into());
    }
    let code = secure::format_code(&code);
    if secure::clean_code(&code) == secure::clean_code(&app.settings.lock().unwrap().code) {
        return Err("own".into());
    }
    let _runtime = tauri::async_runtime::handle().inner().enter();
    let mut slot = app.viewer.lock().unwrap();
    *slot = None;
    let options = viewer::Options {
        signal_url: secure::server(&code),
        code,
        name: app.name(),
        device: app.settings.lock().unwrap().device.clone(),
        volume: app.volume.clone(),
        fast,
    };
    let presenter = app.surface.get().ok_or("window")?.presenter();
    *slot = Some(viewer::Viewer::start(options, app.ui.clone(), presenter).map_err(|e| format!("{e:#}"))?);
    Ok(())
}

/// Quick response (true) or quality (false), decided by the one who watches.
#[tauri::command]
fn view_mode(app: State<App>, fast: bool) {
    if let Some(v) = app.viewer.lock().unwrap().as_ref() {
        v.stats.fast.store(fast, Relaxed);
    }
}

#[tauri::command]
fn tile_mode(app: State<App>, id: u32, fast: bool) {
    if let Some(v) = app.room.lock().unwrap().as_ref().and_then(|r| r.tiles.get(&id)).and_then(|t| t.viewer.as_ref()) {
        v.stats.fast.store(fast, Relaxed);
    }
}

#[tauri::command(async)]
fn view_stop(app: State<App>) {
    let old = app.viewer.lock().unwrap().take();
    drop(old);
}

#[tauri::command(async)]
fn view_status(app: State<App>) -> Option<Value> {
    app.viewer.lock().unwrap().as_ref().map(|v| v.status())
}

// ---- Rooms ----

#[tauri::command]
async fn line_ping() -> Option<u32> {
    net::ping().await
}

#[tauri::command]
fn new_room_code(app: State<App>) -> String {
    secure::on_server(&secure::new_code(), &app.settings.lock().unwrap().server)
}

/// Returns this member's id and the code others use to watch what this computer shares here.
#[tauri::command(async)]
fn room_enter(app: State<App>, code: String, at: String) -> Reply<Value> {
    if !secure::is_code(&code) {
        return Err("code".into());
    }
    let _runtime = tauri::async_runtime::handle().inner().enter();
    let code = secure::format_code(&code);
    let (device, card) = { let s = app.settings.lock().unwrap(); (s.device.clone(), card(&s, &code)) };
    let room = secure::Room::party(&code);
    app.watches.lock().unwrap().remove(&code); // looks again from the start, in case it had given up
    let party = party::Party::enter(&secure::server(&code), &code, &at, secure::passport(&device, &room), card, app.ui.clone());
    let share = secure::share_code(&device, &room).0;
    let reply = json!({ "id": party.id, "share": share, "code": code });
    *app.room.lock().unwrap() = Some(Inside { party, code, tiles: HashMap::new(), bridges: HashMap::new() });
    Ok(reply)
}

#[tauri::command(async)]
fn room_leave(app: State<App>, window: tauri::WebviewWindow) {
    let (host, inside) = (app.host.lock().unwrap().take(), app.room.lock().unwrap().take());
    drop(host);
    let Some(mut inside) = inside else { return };
    app.changed.notify_one(); // the account waits while one is in a room
    for (_, t) in inside.tiles.drain() {
        close_tile(&window, t);
    }
    // Lets the last goodbye out.
    std::thread::sleep(std::time::Duration::from_millis(150));
}

#[tauri::command]
fn room_say(app: State<App>, to: String, value: Value) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.say(&to, &value);
    }
}

/// What those who have this room saved see of this person while inside. Returns it, for the members to hear.
#[tauri::command]
fn room_card(app: State<App>, sharing: bool, kind: String, dev: String) -> Value {
    let s = app.settings.lock().unwrap().clone();
    let room = app.room.lock().unwrap();
    let Some(r) = room.as_ref() else { return Value::Null };
    let mut c = card(&s, &r.code);
    c["sharing"] = sharing.into();
    (c["kind"], c["dev"]) = (kind.into(), dev.into());
    r.party.show(c.clone());
    c
}

#[tauri::command]
fn room_remove(app: State<App>, id: String, ban: bool, name: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.remove(&id, ban, &name);
    }
}

/// To another room of the server one is in.
#[tauri::command]
fn room_go(app: State<App>, at: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.go(&at);
    }
}

/// For admins, also from outside: rooms are made, named and removed, and people carried between them.
#[tauri::command]
fn room_arrange(app: State<App>, code: String, what: Value) {
    if let Some(w) = app.watches.lock().unwrap().get(&code) {
        w.arrange(what);
    }
}

/// Writes into a chat of a server, also from outside of its rooms.
#[tauri::command]
fn chat_send(app: State<App>, code: String, at: String, key: String, text: String) {
    if let Some(w) = app.watches.lock().unwrap().get(&code) {
        w.write(at, key, text.chars().take(2000).collect());
    }
}

/// An address somebody wrote, in the browser. Nothing but pages of the web.
#[tauri::command]
fn open_link(url: String) {
    if (url.starts_with("https://") || url.starts_with("http://")) && url.len() < 2000 && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        people::browse(&url);
    }
}

/// Keeps a server's picture where its members can find it, and says by which key. An admin then tells the others.
#[tauri::command]
async fn server_face(code: String, face: String) -> Reply<String> {
    if !vault::is_face(&face) {
        return Err("bad".into());
    }
    let key = secure::random_hex()[..32].to_string();
    if vault::put_face(&secure::server(&code), &key, &face).await { Ok(key) } else { Err("silent".into()) }
}

/// Where the shared screens are heard: a speaker by its Windows name, or empty for the default one.
#[tauri::command]
fn set_speaker(name: String) {
    funcord_core::audio::set_speaker(&name);
}

#[tauri::command]
fn room_unban(app: State<App>, pid: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.unban(&pid);
    }
}

#[tauri::command]
fn room_mute(app: State<App>, id: Option<String>, pid: Option<String>, on: bool, name: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.mute(id.as_deref(), pid.as_deref(), on, &name);
    }
}

#[tauri::command]
fn room_name(app: State<App>, name: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.name(&name);
    }
}

#[tauri::command]
fn room_admin(app: State<App>, id: Option<String>, pid: Option<String>, on: bool, name: String) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        r.party.admin(id.as_deref(), pid.as_deref(), on, &name);
    }
}

/// How long the camera took to open, for the report.
#[tauri::command]
fn camera_took(ms: u32) {
    log::line(&format!("camera: opened in {ms} ms"));
}

/// Asked for once the page listens.
#[tauri::command]
fn watch_rooms(handle: AppHandle, app: State<App>) {
    app.watch_rooms();
    app.publish_face(&handle);
}

/// Changes only what this person calls it, not its place in the list.
#[tauri::command]
fn room_rename(app: State<App>, code: String, name: String) {
    app.edit(|s| s.rooms.iter_mut().filter(|r| r.code == code).for_each(|r| r.name = name.trim().chars().take(32).collect()));
}

#[tauri::command]
fn room_save(handle: AppHandle, app: State<App>, code: String, name: String) {
    let (code, name) = (secure::format_code(&code), name.trim().chars().take(32).collect::<String>());
    app.edit(|s| {
        s.rooms.retain(|r| !secure::same_code(&r.code, &code));
        s.rooms.insert(0, Friend { code, name });
    });
    app.watch_rooms();
    app.publish_face(&handle);
}

#[tauri::command]
fn room_forget(app: State<App>, code: String) {
    app.edit(|s| s.rooms.retain(|r| !secure::same_code(&r.code, &code)));
    // Off the list of its members too. The connection stays a moment, until that was said.
    if let Some(w) = app.watches.lock().unwrap().remove(&code) {
        w.arrange(json!({ "t": "member-drop" }));
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            drop(w);
        });
    }
    app.watch_rooms();
}

fn close_tile(window: &tauri::WebviewWindow, t: Tile) {
    drop(t.viewer);
    let surface = t.surface;
    let _ = window.run_on_main_thread(move || surface.destroy());
}

fn new_surface(app: &App, window: &tauri::WebviewWindow, id: u32) -> Reply<Surface> {
    // Windows belong to the thread that creates them.
    let (tx, rx) = std::sync::mpsc::channel();
    let (parent, ui) = (window.hwnd().map_err(|e| e.to_string())?.0 as isize, app.ui.clone());
    let _ = window.run_on_main_thread(move || drop(tx.send(Surface::create(parent, id as isize, ui).map_err(|e| format!("{e:#}")))));
    rx.recv().map_err(|e| e.to_string())?
}

/// Shows what this computer itself shares, among the others' screens.
#[tauri::command(async)]
fn own_tile(app: State<App>, window: tauri::WebviewWindow, id: u32) -> Reply<()> {
    let surface = new_surface(&app, &window, id)?;
    let tile = Tile { viewer: None, surface, volume: Default::default() };
    let host = app.host.lock().unwrap();
    let mut room = app.room.lock().unwrap();
    let (Some(h), Some(r)) = (host.as_ref(), room.as_mut()) else {
        drop(room);
        close_tile(&window, tile);
        return Err("not sharing".into());
    };
    h.mirror(surface);
    r.tiles.insert(id, tile);
    Ok(())
}

/// Starts watching one member's screen. Nothing of it is downloaded before this or after `tile_close`.
#[tauri::command(async)]
fn tile_open(app: State<App>, window: tauri::WebviewWindow, id: u32, code: String, volume: u32, fast: bool) -> Reply<()> {
    if !secure::is_code(&code) {
        return Err("code".into());
    }
    let _runtime = tauri::async_runtime::handle().inner().enter();
    let surface = new_surface(&app, &window, id)?;
    let volume = Arc::new(AtomicU32::new(volume.min(200)));
    let (name, device) = (app.name(), app.settings.lock().unwrap().device.clone());
    // Members share on the server where the room itself meets, whatever their message says.
    let server = secure::server(&app.room.lock().unwrap().as_ref().ok_or("no room")?.code);
    let options = viewer::Options { signal_url: server, code, name, device, volume: volume.clone(), fast };
    let out = app.ui.clone();
    let ui: Ui = Arc::new(move |e, v| out("tile", json!({ "id": id, "e": e, "v": v })));
    let tile = match viewer::Viewer::start(options, ui, surface.presenter()) {
        Ok(v) => Tile { viewer: Some(v), surface, volume },
        Err(e) => {
            close_tile(&window, Tile { viewer: None, surface, volume });
            return Err(format!("{e:#}"));
        }
    };
    let mut room = app.room.lock().unwrap();
    let old = match room.as_mut() {
        Some(r) => r.tiles.insert(id, tile),
        None => Some(tile), // left meanwhile
    };
    drop(room);
    if let Some(t) = old {
        close_tile(&window, t);
    }
    Ok(())
}

#[tauri::command(async)]
fn tile_close(app: State<App>, window: tauri::WebviewWindow, id: u32) {
    let tile = app.room.lock().unwrap().as_mut().and_then(|r| r.tiles.remove(&id));
    if let Some(t) = tile {
        close_tile(&window, t);
    }
}

#[tauri::command]
fn tile_volume(app: State<App>, id: u32, value: u32) {
    if let Some(t) = app.room.lock().unwrap().as_ref().and_then(|r| r.tiles.get(&id)) {
        t.volume.store(value.min(200), Relaxed);
    }
}

/// Closer to one part of a picture: `z` times larger, from this left and top edge (0 to 1).
#[tauri::command]
fn tile_zoom(app: State<App>, id: u32, z: f32, x: f32, y: f32) {
    if let Some(t) = app.room.lock().unwrap().as_ref().and_then(|r| r.tiles.get(&id)) {
        t.surface.zoom(z, x, y);
    }
}

/// Where every picture belongs, in physical pixels; those not listed are hidden. Through `holes` the page shows.
#[tauri::command]
fn tile_layout(app: State<App>, places: Vec<(u32, Place)>, holes: Vec<Place>, quiet: bool) {
    if let Some(r) = app.room.lock().unwrap().as_ref() {
        for (id, t) in &r.tiles {
            t.surface.place(places.iter().find(|p| p.0 == *id).map(|p| p.1), &holes, quiet);
        }
    }
}

#[tauri::command(async)]
fn tile_status(app: State<App>) -> HashMap<u32, Value> {
    let room = app.room.lock().unwrap();
    room.iter().flat_map(|r| &r.tiles).filter_map(|(id, t)| Some((*id, t.viewer.as_ref()?.status()))).collect()
}

/// A local address that stands for another member's voice connection when no direct path exists.
#[tauri::command]
async fn bridge_open(app: State<'_, App>, key: String, id: String, first: bool) -> Reply<String> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("bad id".into());
    }
    let server = secure::server(&app.room.lock().unwrap().as_ref().ok_or("no room")?.code);
    let bridge = relay::Bridge::open(&server, &id, first).await.map_err(|e| format!("{e:#}"))?;
    let address = bridge.address.to_string();
    if let Some(r) = app.room.lock().unwrap().as_mut() {
        r.bridges.insert(key, bridge);
    }
    Ok(address)
}

#[tauri::command]
fn bridge_close(app: State<App>, key: String) {
    if let Some(r) = app.room.lock().unwrap().as_mut() {
        r.bridges.remove(&key);
    }
}

#[tauri::command(async)]
fn report() -> String {
    log::text()
}

#[tauri::command]
fn set_volume(app: State<App>, value: u32) {
    app.volume.store(value.min(100), Relaxed);
}

/// Shows the video surface above the page; `bar` is the height left for controls and `top` that of the title bar, in physical pixels.
#[tauri::command]
fn video_layout(app: State<App>, visible: bool, top: i32, bar: i32) {
    app.top.store(top.max(0), Relaxed);
    app.bar.store(if visible { bar.max(0) } else { -1 }, Relaxed);
    if let Some(s) = app.surface.get() {
        s.layout(visible, top.max(0), bar.max(0));
    }
}

#[tauri::command]
fn fullscreen(window: tauri::WebviewWindow, on: Option<bool>) -> bool {
    let on = on.unwrap_or(!window.is_fullscreen().unwrap_or(false));
    #[cfg(feature = "testing")]
    if std::env::var("FUNCORD_DATA").is_ok() && std::env::var("FUNCORD_SHOW").is_err() {
        return on; // tests stay out of sight
    }
    let _ = window.set_fullscreen(on);
    on
}

#[tauri::command]
fn clipboard(text: Option<String>) -> String {
    use windows::Win32::Foundation::{HANDLE, HGLOBAL};
    use windows::Win32::System::{DataExchange::*, Memory::*, Ole::CF_UNICODETEXT};
    unsafe {
        if (0..10).all(|_| OpenClipboard(None).inspect_err(|_| std::thread::sleep(std::time::Duration::from_millis(20))).is_err()) {
            return String::new();
        }
        let mut out = String::new();
        if let Some(text) = text {
            let data: Vec<u16> = text.encode_utf16().chain([0]).collect();
            let _ = EmptyClipboard();
            if let Ok(m) = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2) {
                std::ptr::copy_nonoverlapping(data.as_ptr(), GlobalLock(m) as *mut u16, data.len());
                let _ = GlobalUnlock(m);
                let _ = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(m.0)));
            }
        } else if let Ok(h) = GetClipboardData(CF_UNICODETEXT.0 as u32) {
            let m = HGLOBAL(h.0);
            let p = GlobalLock(m) as *const u16;
            if !p.is_null() {
                let n = (0..(GlobalSize(m) / 2).min(200)).take_while(|i| *p.add(*i) != 0).count();
                out = String::from_utf16_lossy(std::slice::from_raw_parts(p, n));
                let _ = GlobalUnlock(m);
            }
        }
        let _ = CloseClipboard();
        out
    }
}

/// The page is a program of its own, and may die alone. Without it nothing can be controlled, so all it had
/// started ends, and it starts again and returns to its room.
fn page_died(window: &tauri::WebviewWindow) {
    let window = window.clone();
    std::thread::spawn(move || {
        let app = window.state::<App>();
        let often = {
            let mut d = app.deaths.lock().unwrap();
            d.retain(|t| t.elapsed().as_secs() < 60);
            d.push(std::time::Instant::now());
            d.len()
        };
        let (host, viewer, room) = (app.host.lock().unwrap().take(), app.viewer.lock().unwrap().take(), app.room.lock().unwrap().take());
        app.bar.store(-1, Relaxed);
        if let Some(s) = app.surface.get() {
            s.layout(false, 0, 0);
        }
        // If the room itself is what kills it, stop at the first screen.
        *app.back.lock().unwrap() = room.as_ref().filter(|_| often < 3).map(|r| r.code.clone());
        if let Some(mut r) = room {
            for (_, t) in r.tiles.drain() {
                close_tile(&window, t);
            }
        }
        drop((host, viewer));
        if often > 3 {
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
        log::line(&format!("page starts again: {:?}", window.reload().err()));
    });
}

/// After the page died: the room it was in, once.
#[tauri::command]
fn came_back(app: State<App>) -> Value {
    let died = app.deaths.lock().unwrap().last().is_some_and(|t| t.elapsed().as_secs() < 30);
    json!({ "died": died, "room": app.back.lock().unwrap().take() })
}

/// Not in the isolated copies of the tests.
fn updating() -> bool {
    !cfg!(feature = "testing") || std::env::var("FUNCORD_DATA").is_err()
}

fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.clone();
    let ui: Ui = Arc::new(move |event, value| {
        let _ = handle.emit("ui", json!({ "e": event, "v": value }));
    });
    if let Some(dir) = settings::folder() {
        funcord_core::log::open(dir.join("log.txt"));
        log::line(concat!("FunCord ", env!("CARGO_PKG_VERSION")));
        std::thread::spawn(log::system);
    }
    app.manage(App {
        settings: Mutex::new(settings::load()),
        host: Mutex::new(None),
        viewer: Mutex::new(None),
        volume: Arc::new(AtomicU32::new(100)),
        surface: OnceLock::new(),
        bar: AtomicI32::new(-1),
        top: AtomicI32::new(0),
        changed: Default::default(),
        look: Default::default(),
        people: Default::default(),
        signing: Default::default(),
        faces: Default::default(),
        ui: ui.clone(),
        room: Mutex::new(None),
        watches: Default::default(),
        back: Default::default(),
        deaths: Default::default(),
    });
    let (theme, lang) = {
        let s = app.state::<App>().settings.lock().unwrap().clone();
        // Before there was a choice, everything was Arabic.
        (s.theme, if s.lang.is_empty() && !s.rooms.is_empty() { "ar".into() } else { s.lang })
    };
    #[cfg(feature = "testing")]
    let lang = std::env::var("FUNCORD_LANG").unwrap_or(lang);
    tauri::async_runtime::spawn(keep_account(app.clone()));
    app.state::<App>().meet_people(app);
    let (back, bar) = colours(&theme);
    // WebView2 will not let the page start a sound on its own until the user has clicked, but the room sounds play by
    // themselves (someone joins, mutes, shares a screen), so the webview is told to allow sound without a click. The rest
    // of the string is wry's own default, kept because setting this replaces it. FUNCORD_BROWSER_ARGS is for tests.
    let browser_args = format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required {}",
        std::env::var("FUNCORD_BROWSER_ARGS").unwrap_or_default()
    );
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .additional_browser_args(browser_args.trim_end());
    #[cfg(feature = "testing")]
    let hidden = std::env::var("FUNCORD_DATA").is_ok() && std::env::var("FUNCORD_SHOW").is_err();
    #[cfg(feature = "testing")]
    let builder = match std::env::var("FUNCORD_DATA") {
        // Out of sight, so tests don't disturb whoever is using the computer.
        Ok(dir) => (if hidden { builder.position(-6000.0, 100.0).focused(false).skip_taskbar(true) } else { builder }).data_directory(dir.into()),
        _ => builder,
    };
    if updating() {
        settings::bring_page();
    }
    let window = builder
        .title("FunCord")
        .decorations(false)
        .shadow(true)
        .inner_size(1180.0, 760.0)
        .min_inner_size(380.0, 420.0)
        .background_color(back)
        .theme(Some(bar))
        .initialization_script(format!("window.FUNCORD_THEME={};window.FUNCORD_LANG={}", json!(theme), json!(lang)))
        .on_permission_request(|_, kind| match kind {
            // The page is our own; it asks only when the user turns the microphone or camera on.
            PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .on_navigation(|u| matches!(u.host_str(), Some("tauri.localhost")) || u.scheme() == "tauri")
        .build()?;
    let surface = Surface::create(window.hwnd()?.0 as isize, 0, ui)?;
    let _ = app.state::<App>().surface.set(surface);
    let busy = app.clone();
    funcord_core::pace::keep(move || {
        let a = busy.state::<App>();
        a.room.lock().unwrap().is_some() || a.host.lock().unwrap().is_some() || a.viewer.lock().unwrap().is_some()
    });
    if updating() {
        tauri::async_runtime::spawn(update::keep(app.clone()));
    }
    let again = window.clone();
    window.with_webview(move |w| unsafe { page::guard(&w.controller(), move || page_died(&again)) })?;
    Ok(())
}

fn main() {
    unsafe {
        use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
        use windows::Win32::System::{Com::*, Threading::CreateMutexW};
        use windows::Win32::UI::WindowsAndMessaging::*;
        windows::Win32::Media::timeBeginPeriod(1);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let single = !cfg!(feature = "testing") || std::env::var("FUNCORD_DATA").is_err();
        let mutex = single.then(|| CreateMutexW(None, true, windows::core::w!("Local\\app.funcord")));
        if mutex.is_some() && GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(h) = FindWindowW(None, windows::core::w!("FunCord")) {
                if IsIconic(h).as_bool() {
                    let _ = ShowWindow(h, SW_RESTORE);
                }
                let _ = SetForegroundWindow(h);
            }
            return;
        }
        std::mem::forget(mutex);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .setup(|app| setup(app.handle()))
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) => {
                let app = window.state::<App>();
                let bar = app.bar.load(Relaxed);
                if let (Some(s), true) = (app.surface.get(), bar >= 0) {
                    s.layout(true, app.top.load(Relaxed), bar);
                }
            }
            // Say goodbye to the other side before leaving.
            WindowEvent::Destroyed => {
                let app = window.state::<App>();
                let (h, v, r) = (app.host.lock().unwrap().take(), app.viewer.lock().unwrap().take(), app.room.lock().unwrap().take());
                if h.is_some() || v.is_some() || r.is_some() {
                    let closing = std::thread::spawn(move || drop((h, v, r)));
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    if closing.is_finished() {
                        let _ = closing.join();
                    }
                }
                update::at_the_end(window.app_handle());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            state, set_profile, room_face, face, account_key, account_use, set_lang, window_do, set_server, set_theme, new_code, forget_friend, remember_friend, list_sources, source_picture, host_start, host_stop, host_status, host_kick, view_start,
            view_stop, view_status, set_volume, video_layout, fullscreen, clipboard, new_room_code, line_ping, room_card, room_remove, room_unban, room_admin, room_mute, room_name, camera_took, room_go, room_arrange, chat_send, open_link, server_face, set_speaker, room_rename, watch_rooms,
            room_enter, room_leave, room_say, room_save, room_forget, tile_open, own_tile, tile_close, tile_volume, tile_zoom, tile_layout, tile_status, tile_mode, view_mode, bridge_open, bridge_close,
            invite, open_guide, update::update_news, update::update_now, update::update_later, report, came_back, google_ready, google_in, google_stop, google_out, people_ask, people_now,
            mate_write, mate_letters, mate_drop, mate_ring, mate_quiet, member_ring, call_light
        ])
        .run(tauri::generate_context!())
        .expect("could not start");
}
