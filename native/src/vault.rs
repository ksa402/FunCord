//! Small sealed things kept on the server: profile pictures and accounts. The server sees neither what they are nor whose.
use crate::secure::{self, Room};
use crate::settings::{Friend, Settings};
use crate::signal::{Incoming, Signal};
use serde_json::{Value, json};
use std::time::Duration;

pub const MAX_FACE: usize = 24_000;

/// One question, one answer. None: no answer in time.
async fn ask(server: &str, place: &Room, question: Value) -> Option<Value> {
    let mut signal = Signal::connect(format!("{server}/vault/{}", place.id), "shoof1".into());
    signal.tx.send(question).ok()?;
    match tokio::time::timeout(Duration::from_secs(10), signal.rx.recv()).await {
        Ok(Some(Incoming::Message(m))) => Some(m),
        _ => None,
    }
}

/// Pictures come from others: nothing but a small picture may pass.
pub fn is_face(text: &str) -> bool {
    let body = ["data:image/webp;base64,", "data:image/jpeg;base64,", "data:image/png;base64,"].iter().find_map(|p| text.strip_prefix(p));
    text.len() <= MAX_FACE && body.is_some_and(|b| !b.is_empty() && b.bytes().all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c)))
}
pub fn is_face_key(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub async fn put_face(server: &str, key: &str, face: &str) -> bool {
    let place = Room::vault(key, "face");
    ask(server, &place, json!({ "t": "put", "once": true, "d": place.seal("face", &json!(face)) })).await.is_some_and(|m| m["t"] == "saved")
}
pub async fn get_face(server: &str, key: &str) -> Option<String> {
    let place = Room::vault(key, "face");
    let m = ask(server, &place, json!({ "t": "get" })).await?;
    let face = place.unseal("face", m["d"].as_str()?).ok()?.as_str()?.to_string();
    is_face(&face).then_some(face)
}

// ---- The account: what makes this person the same on another computer ----

fn content(s: &Settings) -> Value {
    json!({ "name": s.name, "face": s.face, "faceKey": s.face_key, "rooms": s.rooms, "hidden": s.hidden, "device": s.device, "code": s.code, "token": s.token, "friends": s.friends.iter().take(60).collect::<Vec<_>>() })
}
/// Tells whether anything changed since it was last kept.
pub fn mark(s: &Settings) -> String {
    use sha2::Digest;
    secure::hex(&sha2::Sha256::digest(content(s).to_string()))[..16].to_string()
}
/// Every room once. Another device may write its code with the server's name, and this one without.
pub fn tidy(s: &mut Settings) {
    for list in [&mut s.rooms, &mut s.friends] {
        let mut once: Vec<Friend> = vec![];
        for mut f in std::mem::take(list) {
            f.code = secure::format_code(&f.code);
            if !once.iter().any(|o| secure::same_code(&o.code, &f.code)) {
                once.push(f);
            }
        }
        *list = once;
    }
    for h in &mut s.hidden {
        *h = s.rooms.iter().find(|r| secure::same_code(&r.code, h)).map_or_else(|| secure::format_code(h), |r| r.code.clone());
    }
}
/// Takes over what another computer of the same person kept. `mine_too`: this one had news of its own, so rooms of both stay.
pub fn adopt(s: &mut Settings, v: &Value, mine_too: bool) -> bool {
    let text = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let list = |k: &str| serde_json::from_value::<Vec<Friend>>(v[k].clone()).unwrap_or_default();
    if text("device").len() != 64 || text("token").len() != 64 || !secure::is_code(&text("code")) {
        return false;
    }
    let join = |mut new: Vec<Friend>, old: &[Friend]| {
        if mine_too {
            for o in old {
                if !new.iter().any(|n| secure::same_code(&n.code, &o.code)) {
                    new.push(o.clone());
                }
            }
        }
        new
    };
    s.rooms = join(list("rooms"), &s.rooms);
    s.friends = join(list("friends"), &s.friends);
    s.hidden = serde_json::from_value(v["hidden"].clone()).unwrap_or_default();
    tidy(s);
    (s.device, s.code, s.token) = (text("device"), text("code"), text("token"));
    if !mine_too || s.name.is_empty() {
        s.name = text("name").chars().take(32).collect();
        let face = text("face");
        (s.face, s.face_key) = if is_face(&face) && is_face_key(&text("faceKey")) { (face, text("faceKey")) } else { Default::default() };
    }
    true
}
pub enum Kept {
    /// Safely there, since this moment.
    Saved(u64),
    /// Another computer was faster: take this over first.
    Newer(Value, u64),
    /// Nothing there.
    Empty,
    Failed,
}
pub async fn put_account(s: &Settings) -> Kept {
    let place = Room::vault(&s.account, "account");
    let question = json!({ "t": "put", "seen": s.synced, "d": place.seal("account", &content(s)) });
    answer(&place, ask(&secure::server(&secure::on_server(&s.account, &s.server)), &place, question).await)
}
pub async fn get_account(key: &str) -> Kept {
    let place = Room::vault(key, "account");
    answer(&place, ask(&secure::server(key), &place, json!({ "t": "get" })).await)
}
fn answer(place: &Room, m: Option<Value>) -> Kept {
    let Some(m) = m else { return Kept::Failed };
    let at = m["at"].as_u64().unwrap_or(0);
    match (m["t"].as_str(), m["d"].as_str()) {
        (Some("saved"), _) => Kept::Saved(at),
        (Some("value"), None) => Kept::Empty,
        (Some("value" | "newer"), Some(d)) => place.unseal("account", d).map(|v| Kept::Newer(v, at)).unwrap_or(Kept::Failed),
        _ => Kept::Failed,
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[test]
    fn accounts() {
        let friend = |c: &str| Friend { code: c.into(), name: c.into() };
        let (mut a, mut b) = (Settings::default(), Settings::default());
        (a.name, a.rooms, b.rooms) = ("سعد".into(), vec![friend("1")], vec![friend("2")]);
        let before = mark(&b);
        assert!(adopt(&mut b, &content(&a), true) && b.rooms.len() == 2 && b.device == a.device && b.name == "سعد" && mark(&b) != before);
        assert!(adopt(&mut b, &content(&a), false) && b.rooms.len() == 1 && mark(&b) == mark(&a));
        assert!(!adopt(&mut b, &json!({ "name": "x" }), false) && b.name == "سعد");
    }
    #[test]
    fn faces() {
        assert!(is_face("data:image/webp;base64,AAA+/=="));
        for bad in ["", "data:image/webp;base64,", "data:image/svg+xml;base64,AAAA", "data:image/webp;base64,A\"onload", "https://x.y/a.png"] {
            assert!(!is_face(bad), "{bad}");
        }
    }
}
