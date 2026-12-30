//! New versions come from the releases on GitHub. Only files signed with the project's own key are accepted.
use crate::App;
use serde_json::{Value, json};
use funcord_core::{log, settings};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where an installer that runs after the program lies, and is cleared away the next time.
const LEFT: &str = "funcord-update-";

#[derive(Default)]
pub struct Updates {
    /// Downloaded, checked, and waiting for a moment when nobody is in a room.
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    busy: AtomicBool,
    /// The person said "later": it is offered, not forced.
    later: AtomicBool,
    /// What the page was last told, for one that opens later.
    said: Mutex<Value>,
}

fn say(app: &AppHandle, state: &str, version: &str, part: u32) {
    let news = json!({ "state": state, "version": version, "part": part });
    *app.state::<Updates>().said.lock().unwrap() = news.clone();
    (app.state::<App>().ui)("update", news);
}

/// Looks when the program opens, and now and then while it stays open.
pub async fn keep(app: AppHandle) {
    for old in std::fs::read_dir(std::env::temp_dir()).into_iter().flatten().flatten() {
        if old.file_name().to_string_lossy().starts_with(LEFT) {
            let _ = std::fs::remove_dir_all(old.path());
        }
    }
    let mut opening = true;
    loop {
        if app.state::<Updates>().ready.lock().unwrap().is_none() {
            look(&app, opening).await;
        }
        opening = false;
        tokio::time::sleep(Duration::from_secs(3 * 3600)).await;
    }
}

/// `opening`: the program was just opened, so the new version may take its place at once.
async fn look(app: &AppHandle, opening: bool) {
    let updates = app.state::<Updates>();
    if updates.busy.swap(true, Relaxed) {
        return;
    }
    if let Err(e) = fetch(app, opening).await {
        // Offline, or GitHub is silent: the program works without it and looks again later.
        log::line(&format!("update: {e}"));
        say(app, "none", "", 0);
    }
    updates.busy.store(false, Relaxed);
}

async fn fetch(app: &AppHandle, opening: bool) -> tauri_plugin_updater::Result<()> {
    let updates = app.state::<Updates>();
    let Some(update) = app.updater_builder().timeout(Duration::from_secs(20)).build()?.check().await? else { return Ok(()) };
    let version = update.version.clone();
    // One that did not take must not make the program restart forever.
    let tried = app.state::<App>().settings.lock().unwrap().tried == version;
    let at_once = opening && !tried;
    log::line(&format!("update: {version} is out"));
    say(app, if at_once { "getting" } else { "quiet" }, &version, 0);
    let (mut got, mut told) = (0u64, 0);
    let mut get = update.clone();
    get.timeout = Some(Duration::from_secs(900));
    let bytes = get
        .download(
            |piece, whole| {
                got += piece as u64;
                let part = whole.map_or(0, |w| (got * 100 / w.max(1)).min(100) as u32);
                if at_once && part != told {
                    told = part;
                    say(app, "getting", &version, part);
                }
            },
            || {},
        )
        .await?;
    *updates.ready.lock().unwrap() = Some((update, bytes));
    if at_once && !updates.later.load(Relaxed) && app.state::<App>().idle() {
        say(app, "installing", &version, 100);
        tokio::time::sleep(Duration::from_millis(900)).await; // long enough to be read
        if install(app) {
            return Ok(());
        }
    }
    log::line("update: in place when the program is closed");
    say(app, "ready", &version, 100);
    Ok(())
}

/// Puts the new version in place and opens it. On success the program ends here.
fn install(app: &AppHandle) -> bool {
    let state = app.state::<App>();
    if !state.idle() {
        return false;
    }
    let Some((update, bytes)) = app.state::<Updates>().ready.lock().unwrap().take() else { return false };
    {
        let mut s = state.settings.lock().unwrap();
        s.tried = update.version.clone();
        settings::save(&s);
    }
    log::line(&format!("update: installing {}", update.version));
    if let Err(e) = update.install(&bytes) {
        log::line(&format!("update: {e}"));
        *app.state::<Updates>().ready.lock().unwrap() = Some((update, bytes));
        return false;
    }
    true
}

/// The program was closed while a new version waits: it is put in place without a word, and is there the next time.
/// If that goes wrong, opening the program tries again in the usual way.
pub fn at_the_end(app: &AppHandle) {
    use std::os::windows::process::CommandExt;
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
    let Some((update, bytes)) = app.state::<Updates>().ready.lock().unwrap().take() else { return };
    if unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) } != 0 {
        return; // Windows is going down and would cut it off in the middle
    }
    let run = || -> std::io::Result<()> {
        let dir = std::env::temp_dir().join(format!("{LEFT}{}", &funcord_core::secure::random_hex()[..32]));
        std::fs::create_dir(&dir)?; // a new one, so nobody else's file is run
        let file = dir.join("setup.exe");
        std::fs::write(&file, &bytes)?; // its signature was checked when it was downloaded
        const APART: u32 = 0x0000_0008 | 0x0000_0200; // DETACHED_PROCESS, CREATE_NEW_PROCESS_GROUP
        std::process::Command::new(file).args(["/S", "/UPDATE"]).creation_flags(APART).spawn().map(drop)
    };
    match run() {
        Ok(()) => log::line(&format!("update: {} goes in while closed", update.version)),
        Err(e) => log::line(&format!("update: {e}")),
    }
}

#[tauri::command]
pub fn update_news(updates: State<Updates>) -> Value {
    updates.said.lock().unwrap().clone()
}

#[tauri::command]
pub fn update_later(updates: State<Updates>) {
    updates.later.store(true, Relaxed);
}

/// The button. Says "room" while it would throw the person out of one.
#[tauri::command]
pub async fn update_now(app: AppHandle) -> Result<(), String> {
    if !app.state::<App>().idle() {
        return Err("room".into());
    }
    if install(&app) { Ok(()) } else { Err("failed".into()) }
}
