//! Settings, encrypted for this Windows user. Carries over the code, and friends from version 1.
use crate::secure;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::{HLOCAL, LocalFree};
use windows::Win32::Security::Cryptography::*;

#[derive(Clone, Serialize, Deserialize)]
pub struct Friend {
    pub code: String,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub name: String,
    pub code: String,
    /// Proves to the server that this computer owns `code`.
    pub token: String,
    /// Lets hosts recognise this computer.
    pub device: String,
    pub friends: Vec<Friend>,
    pub quality: String,
    pub audio: bool,
    /// Leave Discord and the like out of the shared sound.
    pub no_voice: bool,
    pub rooms: Vec<Friend>,
    /// This person's own server, or nothing for the usual one. Codes made here carry it.
    pub server: String,
    /// The server the program first came with. Kept here, for updates come without one.
    pub usual: String,
    /// The version that was last put in place by itself.
    pub tried: String,
    /// dark, black or light
    pub theme: String,
    /// ar or en; empty until known
    pub lang: String,
    /// The picture others see, as a data address, and the secret under which it is kept on the server.
    pub face: String,
    pub face_key: String,
    /// Rooms where the picture is not shown.
    pub hidden: Vec<String>,
    /// Opens this person's account on another computer.
    pub account: String,
    /// Signed in with Google: proves it to the server. Empty when not.
    pub session: String,
    pub handle: String,
    /// Name or picture changed and the server has not heard yet.
    pub untold: bool,
    /// When the account was last kept, and what it held then.
    pub synced: u64,
    pub synced_mark: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            name: String::new(),
            code: secure::new_code(),
            token: secure::random_hex(),
            device: secure::random_hex(),
            friends: vec![],
            quality: "native60".into(),
            audio: true,
            no_voice: true,
            rooms: vec![],
            server: String::new(),
            usual: String::new(),
            tried: String::new(),
            theme: "dark".into(),
            lang: String::new(),
            face: String::new(),
            face_key: String::new(),
            hidden: vec![],
            account: secure::new_key(),
            session: String::new(),
            handle: String::new(),
            untold: false,
            synced: 0,
            synced_mark: String::new(),
        }
    }
}

fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        if protect {
            CryptProtectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out).ok()?;
        } else {
            CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out).ok()?;
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(out.pbData as _)));
        Some(bytes)
    }
}

fn file() -> PathBuf {
    #[cfg(feature = "testing")]
    if let Ok(dir) = std::env::var("FUNCORD_DATA") {
        return Path::new(&dir).join("settings.bin");
    }
    Path::new(&std::env::var("APPDATA").unwrap_or_default()).join("app.funcord").join("settings.bin")
}

pub fn folder() -> Option<PathBuf> {
    let dir = file().parent()?.to_path_buf();
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

pub fn load() -> Settings {
    let current = std::fs::read(file()).ok().and_then(|b| dpapi(&b, false)).and_then(|b| serde_json::from_slice(&b).ok());
    let settings = current.or_else(|| {
        #[cfg(feature = "testing")]
        if std::env::var("FUNCORD_DATA").is_ok() {
            return None;
        }
        // Up to 3.2 the program was called Shoof and kept its things under that name.
        let home = std::env::var("APPDATA").ok()?;
        let before = std::fs::read(Path::new(&home).join("app.shoof.native").join("settings.bin")).ok().and_then(|b| dpapi(&b, false)).and_then(|b| serde_json::from_slice(&b).ok());
        before.or_else(|| version_1(&Path::new(&home).join("Shoof")))
    });
    let mut settings = settings.unwrap_or_default();
    let built_in = crate::BUILT_IN.map(String::from);
    #[cfg(feature = "testing")]
    let built_in = std::env::var("FUNCORD_USUAL").ok().or(built_in);
    if let Some(host) = built_in.and_then(|s| secure::host_of(&s)) {
        settings.usual = host;
    }
    know_server(&settings);
    crate::vault::tidy(&mut settings);
    save(&settings);
    settings
}

/// What the page itself remembers (devices, volumes, how it looks), from the time of the old name.
pub fn bring_page() {
    let Ok(home) = std::env::var("LOCALAPPDATA") else { return };
    let part = Path::new("EBWebView").join("Default").join("Local Storage").join("leveldb");
    let (from, to) = (Path::new(&home).join("app.shoof.native").join(&part), Path::new(&home).join("app.funcord").join(&part));
    if to.exists() || std::fs::create_dir_all(&to).is_err() {
        return;
    }
    for f in std::fs::read_dir(from).into_iter().flatten().flatten().filter(|f| f.file_name() != "LOCK") {
        let _ = std::fs::copy(f.path(), to.join(f.file_name()));
    }
}

/// Codes that name no server mean the one the program came with, or else the one this person chose.
pub fn know_server(s: &Settings) {
    if s.usual.is_empty() { secure::set_usual(&s.server, false) } else { secure::set_usual(&s.usual, true) }
}

pub fn save(settings: &Settings) {
    let path = file();
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    if let Some(bytes) = serde_json::to_vec(settings).ok().and_then(|b| dpapi(&b, true)) {
        let temp = path.with_extension("tmp");
        if std::fs::write(&temp, bytes).is_ok() {
            let _ = std::fs::rename(&temp, &path);
        }
    }
}

/// Version 1 used Chromium's storage: an AES key sealed by Windows, kept in "Local State".
pub fn version_1(dir: &Path) -> Option<Settings> {
    let state: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("Local State")).ok()?).ok()?;
    let sealed = base64::engine::general_purpose::STANDARD.decode(state["os_crypt"]["encrypted_key"].as_str()?).ok()?;
    let key = dpapi(sealed.strip_prefix(b"DPAPI")?, false)?;
    let data = std::fs::read(dir.join("settings.bin")).ok()?;
    let data = data.strip_prefix(b"v10")?;
    let (nonce, body) = data.split_at_checked(12)?;
    let plain = Aes256Gcm::new_from_slice(&key).ok()?.decrypt(Nonce::from_slice(nonce), body).ok()?;
    serde_json::from_slice(&plain).ok()
}

#[cfg(test)]
mod test {
    /// Needs version 1 installed for this Windows user: cargo test -- --ignored. Prints no secrets.
    #[test]
    #[ignore]
    fn reads_version_1() {
        let dir = std::path::Path::new(&std::env::var("APPDATA").unwrap()).join("Shoof");
        let s = super::version_1(&dir).expect("version 1 settings");
        assert!(crate::secure::is_code(&s.code) && s.token.len() == 64 && !s.device.is_empty());
        println!("friends {} named {}", s.friends.len(), !s.name.is_empty());
    }
}
