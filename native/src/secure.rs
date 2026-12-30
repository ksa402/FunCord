//! The invite code is an 80-bit secret. The server only sees a one-way room id derived from it;
//! everything the two apps say while connecting is sealed with a key derived from it.
//! Compatible with version 1.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Result, anyhow, ensure};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;
use std::sync::RwLock;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn random_hex() -> String {
    let mut b = [0u8; 32];
    rand::rng().fill_bytes(&mut b);
    hex(&b)
}
pub fn new_code() -> String {
    let mut b = [0u8; 16];
    rand::rng().fill_bytes(&mut b);
    format_code(&b.iter().map(|x| ALPHABET[(x & 31) as usize] as char).collect::<String>())
}
/// Opens someone's account on another computer: 120 bits, written like a room's code but longer.
pub fn new_key() -> String {
    let mut b = [0u8; 24];
    rand::rng().fill_bytes(&mut b);
    format_code(&b.iter().map(|x| ALPHABET[(x & 31) as usize] as char).collect::<String>())
}
pub fn is_key(text: &str) -> bool {
    let c = clean_code(text);
    text.split_once('@').is_none_or(|(_, h)| host_of(h).is_some()) && c.len() == 24 && c.bytes().all(|b| ALPHABET.contains(&b))
}
/// The key alone, evenly written, as the server keeps it.
pub fn clean_key(text: &str) -> String {
    format_code(&clean_code(text))
}
/// `text` as the bare address of a server that introduces people: a whole link is fine too.
pub fn host_of(text: &str) -> Option<String> {
    let t = text.trim().to_lowercase();
    let t = t.split("://").last()?.split(['/', '?', '#']).next()?;
    let (name, port) = t.split_once(':').unwrap_or((t, "443"));
    let valid = name.len() <= 100 && name.contains('.') && !name.starts_with('.') && !name.ends_with('.');
    (valid && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') && port.parse::<u16>().is_ok()).then(|| t.to_string())
}
/// The server meant by codes that name none, and whether it is the one the program came with.
static USUAL: RwLock<(String, bool)> = RwLock::new((String::new(), false));

pub fn set_usual(host: &str, came_with: bool) {
    *USUAL.write().unwrap() = (host.into(), came_with);
}
/// Where the people of this code meet: XXXX-XXXX-XXXX-XXXX@server. Empty when no server is known.
pub fn server(code: &str) -> String {
    let host = code.split_once('@').and_then(|(_, h)| host_of(h)).unwrap_or_else(|| USUAL.read().unwrap().0.clone());
    if host.is_empty() {
        return host;
    }
    // Only the tests speak to a server on this computer.
    let scheme = if cfg!(feature = "testing") && host.starts_with("127.0.0.1:") { "ws" } else { "wss" };
    format!("{scheme}://{host}")
}
pub fn on_server(code: &str, host: &str) -> String {
    if host.is_empty() { format_code(code) } else { format_code(&format!("{}@{host}", clean_code(code))) }
}
/// The code as others need it: always with its server, for they may have come with another one or none.
pub fn invite(code: &str) -> String {
    let host = USUAL.read().unwrap().0.clone();
    if code.contains('@') || host.is_empty() { code.into() } else { format!("{code}@{host}") }
}
/// The same room, however its server is written.
pub fn same_code(a: &str, b: &str) -> bool {
    clean_code(a) == clean_code(b) && server(a) == server(b)
}
/// The secret part only.
pub fn clean_code(text: &str) -> String {
    text.split('@').next().unwrap_or("").to_uppercase()
        .chars()
        .filter_map(|c| match c {
            'O' => Some('0'),
            'I' | 'L' => Some('1'),
            c if c.is_ascii_alphanumeric() => Some(c),
            _ => None,
        })
        .collect()
}
pub fn format_code(text: &str) -> String {
    let c = clean_code(text);
    let code = c.as_bytes().chunks(4).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("-");
    // The server the program came with goes without saying, so one room is never listed twice.
    let known = USUAL.read().unwrap();
    match text.split_once('@').and_then(|(_, h)| host_of(h)) {
        Some(host) if !(known.1 && known.0 == host) => format!("{code}@{host}"),
        _ => code,
    }
}
pub fn is_code(text: &str) -> bool {
    let c = clean_code(text);
    // A broken server name must not silently mean the usual server.
    text.split_once('@').is_none_or(|(_, h)| host_of(h).is_some()) && c.len() == 16 && c.bytes().all(|b| ALPHABET.contains(&b))
}

/// Every device of one account has the same one, so letters open on all of them.
fn pair_secret(account: &str) -> [u8; 32] {
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(Some(b"shoof-pair-v1"), clean_code(account).as_bytes()).expand(b"secret", &mut key).unwrap();
    key
}
/// What friends need to seal something for this account.
pub fn pair_public(account: &str) -> String {
    hex(&x25519_dalek::x25519(pair_secret(account), x25519_dalek::X25519_BASEPOINT_BYTES))
}

#[derive(Clone)]
pub struct Room {
    pub id: String,
    cipher: Aes256Gcm,
}

impl Room {
    pub fn derive(code: &str) -> Room {
        Self::with(code, b"shoof-v1")
    }
    /// The same kind of code, but for a room that several people enter.
    pub fn party(code: &str) -> Room {
        Self::with(code, b"shoof-party-v1")
    }
    /// Where one sealed thing is kept, and the key to it. See `vault.rs`.
    pub fn vault(secret: &str, purpose: &str) -> Room {
        Self::with(secret, format!("shoof-{purpose}-v1").as_bytes())
    }
    fn with(code: &str, purpose: &[u8]) -> Room {
        let hk = Hkdf::<Sha256>::new(Some(purpose), clean_code(code).as_bytes());
        let (mut id, mut key) = ([0u8; 32], [0u8; 32]);
        hk.expand(b"room", &mut id).unwrap();
        hk.expand(b"signal", &mut key).unwrap();
        Room { id: hex(&id), cipher: Aes256Gcm::new(&key.into()) }
    }
    /// What only two friends share. `account` is one's own key, `theirs` what the server tells about the friend.
    pub fn pair(account: &str, theirs: &str) -> Option<Room> {
        let mut u = [0u8; 32];
        for (i, b) in u.iter_mut().enumerate() {
            *b = u8::from_str_radix(theirs.get(i * 2..i * 2 + 2)?, 16).ok()?;
        }
        let shared = x25519_dalek::x25519(pair_secret(account), u);
        (theirs.len() == 64 && shared != [0; 32]).then(|| Self::vault(&hex(&shared), "pair"))
    }
    /// The direction and viewer id are authenticated, so the server cannot reflect or re-route messages.
    pub fn seal(&self, context: &str, value: &serde_json::Value) -> String {
        let mut iv = [0u8; 12];
        rand::rng().fill_bytes(&mut iv);
        let body = self
            .cipher
            .encrypt(Nonce::from_slice(&iv), Payload { msg: value.to_string().as_bytes(), aad: context.as_bytes() })
            .expect("encryption cannot fail");
        STANDARD.encode([&iv[..], &body].concat())
    }
    pub fn unseal(&self, context: &str, text: &str) -> Result<serde_json::Value> {
        let bytes = STANDARD.decode(text)?;
        ensure!(bytes.len() > 12, "short message");
        let plain = self
            .cipher
            .decrypt(Nonce::from_slice(&bytes[..12]), Payload { msg: &bytes[12..], aad: context.as_bytes() })
            .map_err(|_| anyhow!("message failed authentication"))?;
        Ok(serde_json::from_slice(&plain)?)
    }
    /// Lets a host recognise a returning viewer without the proof being reusable against another host. One account may
    /// watch from several devices at once, so each has a proof of its own: a host keeps one connection for each proof.
    pub fn viewer_proof(&self, account: &str) -> String {
        self.device_proof(&format!("{account}{}", computer()))
    }
    fn device_proof(&self, secret: &str) -> String {
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(self.id.as_bytes());
        hex(&mac.finalize().into_bytes())
    }
}

/// The code and token under which this computer shares inside a room. Always the same for one room, never the personal code.
pub fn share_code(device: &str, room: &Room) -> (String, String) {
    let hk = Hkdf::<Sha256>::new(Some(b"shoof-share-v1"), format!("{device}{}", room.id).as_bytes());
    let (mut code, mut token) = ([0u8; 16], [0u8; 32]);
    hk.expand(b"code", &mut code).unwrap();
    hk.expand(b"token", &mut token).unwrap();
    (format_code(&code.iter().map(|x| ALPHABET[(x & 31) as usize] as char).collect::<String>()), hex(&token))
}

/// Who this person is to one room's server: a secret, and a mark of the computer. Both are made for this room only, so
/// nobody can follow a person from room to room. The mark survives a reinstallation, or a ban would mean little.
pub fn passport(device: &str, room: &Room) -> String {
    let (mut token, mut mark) = ([0u8; 32], [0u8; 32]);
    Hkdf::<Sha256>::new(Some(b"shoof-person-v1"), format!("{device}{}", room.id).as_bytes()).expand(b"token", &mut token).unwrap();
    Hkdf::<Sha256>::new(Some(b"shoof-computer-v1"), format!("{}{}", computer(), room.id).as_bytes()).expand(b"mark", &mut mark).unwrap();
    format!("shoof1, {}, {}", hex(&token), hex(&mark))
}
/// Windows gives every installation an id of its own.
fn computer() -> String {
    use windows::Win32::System::Registry::*;
    #[cfg(feature = "testing")]
    if let Ok(copy) = std::env::var("FUNCORD_DATA") {
        return copy; // several copies of the program on one computer play different people
    }
    let (mut text, mut size) = ([0u16; 64], 128u32);
    let found = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, windows::core::w!("SOFTWARE\\Microsoft\\Cryptography"), windows::core::w!("MachineGuid"), RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, None, Some(text.as_mut_ptr().cast()), Some(&mut size))
    };
    if found.is_ok() { String::from_utf16_lossy(&text).trim_end_matches('\0').to_string() } else { String::new() }
}

#[cfg(test)]
mod test {
    use super::*;
    // Produced by version 1's secure.js (Web Crypto) for the same inputs.
    #[test]
    fn matches_version_1() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../test/vectors.json")).unwrap();
        let room = Room::derive(v["code"].as_str().unwrap());
        assert_eq!(room.id, v["room"]);
        assert_eq!(room.device_proof("abc"), v["proof"]);
        assert_eq!(room.unseal("host>x", v["sealed"].as_str().unwrap()).unwrap(), serde_json::json!({"type":"asking","name":"خالد"}));
        assert!(room.unseal("viewer>x", v["sealed"].as_str().unwrap()).is_err());
    }
    // Produced by web/talk.js: a friend in the browser and one in the program read each other's letters.
    #[test]
    fn pairs_match_the_browser() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../test/vectors.json")).unwrap();
        let t = |k: &str| v["pair"][k].as_str().unwrap();
        assert!(pair_public(t("a")) == t("publicA") && pair_public(t("b")) == t("publicB"));
        let (a, b) = (Room::pair(t("a"), t("publicB")).unwrap(), Room::pair(t("b"), t("publicA")).unwrap());
        assert!(a.id == t("room") && b.id == t("room"));
        assert_eq!(b.unseal("letter>a>b", t("sealed")).unwrap()["text"], "سلام");
    }
    #[test]
    fn passports() {
        assert_eq!(computer().len(), 36);
        let (a, b) = (Room::party("B3K6-ZSQB-CEJ6-7G10"), Room::party("B3K6-ZSQB-CEJ6-7G11"));
        assert_eq!(passport("x", &a), passport("x", &a));
        let (p, q, r) = (passport("x", &a), passport("x", &b), passport("y", &a));
        let part = |s: &str, i: usize| s.split(", ").nth(i).unwrap().to_string();
        assert!(part(&p, 1) != part(&q, 1) && part(&p, 2) != part(&q, 2), "another room");
        assert!(part(&p, 1) != part(&r, 1) && part(&p, 2) == part(&r, 2), "another person, same computer");
    }
    #[test]
    fn codes() {
        assert!(is_code(&new_code()) && is_key(&new_key()) && !is_key(&new_code()) && !is_code(&new_key()));
        assert_eq!(format_code("b3k6 zsqb cej6 7gio"), "B3K6-ZSQB-CEJ6-7G10");
        let own = format_code("b3k6 zsqb cej6 7gio@https://FunCord.Example.dev/x");
        assert_eq!(own, "B3K6-ZSQB-CEJ6-7G10@funcord.example.dev");
        assert!(is_code(&own) && server(&own) == "wss://funcord.example.dev" && clean_code(&own) == "B3K6ZSQBCEJ67G10");
        assert_eq!(Room::derive(&own).id, Room::derive("B3K6-ZSQB-CEJ6-7G10").id);
        let bare = "B3K6-ZSQB-CEJ6-7G10";
        assert!(server(bare).is_empty() && invite(bare) == bare, "no server is known");
        set_usual("funcord.example.dev", false);
        assert!(server(bare) == "wss://funcord.example.dev" && invite(bare) == own && format_code(&own) == own);
        set_usual("funcord.example.dev", true);
        // Another device wrote the same rooms with the server's name: each is there once, and what was hidden stays hidden.
        let room = |code: &str| crate::settings::Friend { code: code.into(), name: "x".into() };
        let mut s = crate::settings::Settings { rooms: vec![room(&own), room(bare), room("1111-2222-3333-4444@other.dev")], hidden: vec![own.clone()], ..Default::default() };
        crate::vault::tidy(&mut s);
        assert!(s.rooms.len() == 2 && s.rooms[0].code == bare && s.hidden == [bare] && same_code(&own, bare));
        assert!(format_code(&own) == bare && invite(bare) == own && invite("X@other.dev") == "X@other.dev");
        for bad in ["", "nodot", "a b.c", "x.y:99999", "u@v.w", ".a.b"] {
            assert!(!is_code(&format!("B3K6-ZSQB-CEJ6-7G10@{bad}")), "{bad}");
        }
        assert!(!is_code("B3K6-ZSQB") && !is_code("UUUU-UUUU-UUUU-UUUU"));
    }
}
