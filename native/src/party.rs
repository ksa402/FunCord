//! A room: everyone who has its code meets here as equals. Only introductions pass through the server, sealed
//! with a key derived from the code. The interface decides what to say; see ui/room.js.
use crate::Ui;
use crate::secure::Room;
use crate::signal::{Incoming, Signal};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

/// What someone shows to those who have the room's code: name, and whether they share.
type Card = Arc<Mutex<Value>>;

fn sealed_card(room: &Room, card: &Value) -> Value {
    json!({ "t": "card", "d": room.seal("card", card) })
}
/// A list as the server keeps it, with the names readable.
fn readable(room: &Room, list: &Value) -> Vec<Value> {
    let open = |x: &Value| {
        let mut v = room.unseal("card", x["d"].as_str().unwrap_or("")).unwrap_or(json!({}));
        v["name"] = crate::short_name(&v["name"]).into();
        if !v["face"].as_str().is_some_and(crate::vault::is_face_key) {
            v["face"] = "".into();
        }
        v["handle"] = v["handle"].as_str().filter(|h| (3..=20).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._".contains(&b))).unwrap_or("").to_string().into();
        v["pid"] = x["pid"].clone();
        v["at"] = x["at"].clone();
        v
    };
    list.as_array().map(|l| l.iter().map(open).collect()).unwrap_or_default()
}

/// What the owner or an admin called the room; empty when nobody did.
fn room_name(room: &Room, sealed: &Value) -> Value {
    let name = sealed.as_str().filter(|d| !d.is_empty()).and_then(|d| room.unseal("name", d).ok());
    name.and_then(|v| v["name"].as_str().map(|_| crate::short_name(&v["name"]))).unwrap_or_default().into()
}

/// The rooms of a server, with the names readable. Empty names belong to the first room, which nobody named.
fn places(room: &Room, list: &Value) -> Value {
    let all = named(room, list);
    if all.is_empty() { json!([{ "id": "main", "name": "" }]) } else { all.into() }
}
/// `since`: when somebody came into the empty room, by the server's clock.
fn named(room: &Room, list: &Value) -> Vec<Value> {
    let one = |x: &Value| json!({ "id": x["id"], "name": room_name(room, &x["d"]), "since": x["since"] });
    list.as_array().map(|l| l.iter().map(one).collect()).unwrap_or_default()
}

/// Text is sealed for its place and its writer, so the server can neither read it nor put it into another mouth.
fn chat_context(at: &str, pid: &str) -> String {
    format!("chat>{at}>{pid}")
}
/// A message as the page shows it. Nothing for one that cannot be read.
fn message(room: &Room, at: &str, m: &Value) -> Option<Value> {
    let pid = m["pid"].as_str()?;
    let v = room.unseal(&chat_context(at, pid), m["d"].as_str()?).ok()?;
    let face = v["face"].as_str().filter(|f| crate::vault::is_face_key(f)).unwrap_or("");
    Some(json!({ "n": m["n"], "pid": pid, "name": crate::short_name(&v["name"]), "face": face, "text": v["text"].as_str()?.chars().take(4000).collect::<String>() }))
}
/// What the server says about a chat, readable.
fn chat_news(room: &Room, code: &str, m: &Value) -> Option<Value> {
    let at = m["at"].as_str()?;
    let mut news = json!({ "code": code, "t": m["t"], "at": at, "k": m["k"], "n": m["n"], "why": m["why"], "before": m["before"], "more": m["more"] });
    match m["t"].as_str()? {
        "chat" => news["m"] = message(room, at, m)?,
        "chat-log" => {
            news["list"] = m["list"].as_array()?.iter().filter_map(|x| message(room, at, x)).collect::<Vec<_>>().into();
            news["first"] = m["list"][0]["n"].clone(); // where older ones end, also when this one could not be read
        }
        "chat-gone" | "chat-no" => {}
        _ => return None,
    }
    Some(news)
}

pub struct Party {
    room: Room,
    pub id: String,
    tx: UnboundedSender<Value>,
    task: tokio::task::JoinHandle<()>,
    card: Card,
}

impl Party {
    /// `at`: which of its rooms, or empty for the first. `passport`: see `secure::passport`.
    pub fn enter(server: &str, code: &str, at: &str, passport: String, card: Value, ui: Ui) -> Party {
        let room = Room::party(code);
        let id = crate::secure::random_hex()[..32].to_string();
        let base = format!("{server}/party/{}/{id}", room.id);
        let place = move |at: &str| if !at.is_empty() && at.len() <= 36 && at.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { format!("{base}?at={at}") } else { base.clone() };
        let to = Arc::new(Mutex::new(place(at)));
        let mut signal = Signal::connect_to(to.clone(), passport);
        let tx = signal.tx.clone();
        let card: Card = Arc::new(Mutex::new(card));
        let (r, me, mine) = (room.clone(), id.clone(), card.clone());
        let task = tokio::spawn(async move {
            while let Some(m) = signal.rx.recv().await {
                match m {
                    Incoming::Fatal(code) => return ui("room", json!({ "t": "fatal", "code": code })),
                    Incoming::Message(m) if m["t"] == "sig" => {
                        let from = m["from"].as_str().unwrap_or("");
                        if let Some(v) = m["d"].as_str().and_then(|d| r.unseal(&format!("party>{from}>{me}"), d).ok()) {
                            ui("room", json!({ "t": "say", "from": from, "v": v }));
                        }
                    }
                    Incoming::Message(mut m) => {
                        if m["t"] == "welcome" {
                            let _ = signal.tx.send(sealed_card(&r, &mine.lock().unwrap()));
                        }
                        // A connection that breaks comes back to the room one was in.
                        if let Some(at) = m["at"].as_str().filter(|_| m["t"] == "welcome") {
                            *to.lock().unwrap() = place(at);
                        }
                        if m["t"] == "welcome" || m["t"] == "roles" {
                            m["rooms"] = places(&r, &m["rooms"]);
                            for list in ["admins", "bans", "mutes"] {
                                m[list] = readable(&r, &m[list]).into();
                            }
                            m["name"] = room_name(&r, &m["name"]);
                        }
                        ui("room", m)
                    }
                }
            }
        });
        Party { room, id, tx, task, card }
    }
    pub fn say(&self, to: &str, value: &Value) {
        let _ = self.tx.send(json!({ "to": to, "d": self.room.seal(&format!("party>{}>{to}", self.id), value) }));
    }
    /// What those outside see of this person.
    pub fn show(&self, card: Value) {
        let mut now = self.card.lock().unwrap();
        if *now != card {
            *now = card;
            let _ = self.tx.send(sealed_card(&self.room, &now));
        }
    }
    /// Sends a member out for now, or for good. The server decides whether this person may.
    pub fn remove(&self, id: &str, ban: bool, name: &str) {
        let _ = self.tx.send(json!({ "t": "kick", "id": id, "ban": ban, "d": self.room.seal("card", &json!({ "name": name })) }));
    }
    /// Everyone stops hearing this member, or may hear them again.
    pub fn mute(&self, id: Option<&str>, pid: Option<&str>, on: bool, name: &str) {
        let _ = self.tx.send(json!({ "t": "mute", "id": id, "pid": pid, "on": on, "d": self.room.seal("card", &json!({ "name": name })) }));
    }
    /// The room's name, for everyone.
    pub fn name(&self, name: &str) {
        let _ = self.tx.send(json!({ "t": "name", "d": self.room.seal("name", &json!({ "name": name })) }));
    }
    /// To another room of the same server.
    pub fn go(&self, at: &str) {
        let _ = self.tx.send(json!({ "t": "go", "at": at }));
    }
    pub fn unban(&self, pid: &str) {
        let _ = self.tx.send(json!({ "t": "unban", "pid": pid }));
    }
    /// `id`: a member who is here now. `pid`: anyone, also those who are not.
    pub fn admin(&self, id: Option<&str>, pid: Option<&str>, on: bool, name: &str) {
        let _ = self.tx.send(json!({ "t": "admin", "id": id, "pid": pid, "on": on, "d": self.room.seal("card", &json!({ "name": name })) }));
    }
}

impl Drop for Party {
    fn drop(&mut self) {
        self.task.abort();
    }
}

enum Ask {
    Show(Value),
    Arrange(Value),
    Write { at: String, key: String, text: String },
    Ring { pid: String, v: Value },
}

/// Looks at a saved room from outside: who is in it, and who else has the program open.
pub struct Watch {
    name: UnboundedSender<Ask>,
    task: tokio::task::JoinHandle<()>,
}

impl Watch {
    pub fn start(server: String, code: String, passport: String, card: Value, ui: Ui) -> Watch {
        let (name, names) = unbounded_channel();
        Watch { name, task: tokio::spawn(watch(server, code, passport, card, names, ui)) }
    }
    pub fn rename(&self, card: Value) {
        let _ = self.name.send(Ask::Show(card));
    }
    /// What an admin does with the rooms of a server: "move" somebody, "room-add", "room-name", "room-drop",
    /// "room-order", and "icon": the key of the server's picture, sent as its `name`.
    /// The server decides whether this person may.
    pub fn arrange(&self, what: Value) {
        let _ = self.name.send(Ask::Arrange(what));
    }
    /// A message for everyone in the server. `key`: by which the page knows it again.
    pub fn write(&self, at: String, key: String, text: String) {
        let _ = self.name.send(Ask::Write { at, key, text });
    }
    /// Something only one member hears, on every device where the program is open: that somebody calls, or the answer.
    pub fn ring(&self, pid: String, v: Value) {
        let _ = self.name.send(Ask::Ring { pid, v });
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn watch(server: String, code: String, passport: String, mut card: Value, mut names: UnboundedReceiver<Ask>, ui: Ui) {
    let room = Room::party(&code);
    loop {
        let id = &crate::secure::random_hex()[..32];
        let mut signal = Signal::connect(format!("{server}/peek/{}/{id}", room.id), passport.clone());
        let mut me = Value::Null;
        loop {
            tokio::select! {
                Some(ask) = names.recv() => {
                    let _ = signal.tx.send(match ask {
                        Ask::Show(new) => { card = new; sealed_card(&room, &card) }
                        Ask::Arrange(mut m) => {
                            if let Some(name) = m["name"].as_str().map(str::to_string) {
                                m["d"] = room.seal("name", &json!({ "name": name })).into();
                                m.as_object_mut().unwrap().remove("name");
                            }
                            m
                        }
                        Ask::Write { at, key, text } => {
                            let Some(pid) = me.as_str() else { continue }; // not connected yet: the page offers to send it again
                            json!({ "t": "chat-send", "at": at, "k": key, "d": room.seal(&chat_context(&at, pid), &json!({ "name": card["name"], "face": card["face"], "text": text })) })
                        }
                        Ask::Ring { pid, v } => {
                            let Some(me) = me.as_str() else { continue };
                            json!({ "t": "ring", "pid": pid, "d": room.seal(&format!("ring>{me}>{pid}"), &v) })
                        }
                    });
                }
                m = signal.rx.recv() => match m {
                    Some(Incoming::Message(m)) if m["t"] == "hello" => {
                        me = m["you"].clone();
                        ui("presence", json!({ "code": code, "role": m["role"] }));
                        let _ = signal.tx.send(sealed_card(&room, &card));
                    }
                    Some(Incoming::Message(m)) if m["t"] == "inside" => {
                        let people = readable(&room, &m["people"]);
                        let mut seen: Vec<Value> = people.iter().map(|p| p["pid"].clone()).chain([me.clone()]).collect();
                        let mut online = readable(&room, &m["online"]);
                        online.retain(|p| !seen.contains(&p["pid"]) && { seen.push(p["pid"].clone()); true });
                        ui("presence", json!({ "code": code, "name": room_name(&room, &m["name"]), "icon": room_name(&room, &m["icon"]), "rooms": places(&room, &m["rooms"]), "chats": named(&room, &m["chats"]), "last": m["last"], "now": m["now"], "you": me, "people": people, "online": online }));
                    }
                    Some(Incoming::Message(m)) if m["t"] == "members" => ui("presence", json!({ "code": code, "members": readable(&room, &m["list"]) })),
                    Some(Incoming::Message(m)) if m["t"] == "member" => ui("presence", json!({ "code": code, "member": readable(&room, &json!([m]))[0] })),
                    Some(Incoming::Message(m)) if m["t"] == "member-gone" => ui("presence", json!({ "code": code, "gone": m["pid"] })),
                    Some(Incoming::Message(m)) if m["t"] == "ring" => {
                        let from = m["from"].as_str().unwrap_or("");
                        if m["away"] == true {
                            ui("ring", json!({ "code": code, "pid": from, "away": true }));
                        } else if let Some(v) = m["d"].as_str().and_then(|d| room.unseal(&format!("ring>{from}>{}", me.as_str()?), d).ok()) {
                            ui("ring", json!({ "code": code, "pid": from, "v": v }));
                        }
                    }
                    Some(Incoming::Message(m)) if m["t"] == "removed" => ui("presence", json!({ "code": code, "banned": true })),
                    Some(Incoming::Message(m)) => {
                        if let Some(news) = chat_news(&room, &code, &m) {
                            ui("chat", news);
                        }
                    }
                    Some(Incoming::Fatal(_)) | None => break,
                },
            }
        }
        tokio::time::sleep(Duration::from_secs(300)).await; // perhaps the ban is lifted by then
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[test]
    fn cards() {
        let room = Room::party("B3K6-ZSQB-CEJ6-7G10");
        let card = sealed_card(&room, &json!({ "name": "خ".repeat(32), "sharing": true, "face": "a".repeat(32) }));
        assert!(card["d"].as_str().unwrap().len() < 800); // the server keeps no longer ones
        let list = readable(&room, &json!([{ "pid": "a", "d": card["d"] }, { "pid": "b", "d": "" }, { "pid": "c", "d": Room::party("x").seal("card", &json!({ "name": "y" })) }]));
        assert_eq!((list[0]["name"].as_str().unwrap().chars().count(), &list[0]["sharing"], &list[0]["pid"]), (32, &json!(true), &json!("a")));
        assert!(list[1]["name"] == "بدون اسم" && list[2]["name"] == "بدون اسم");
    }
    #[test]
    fn messages() {
        let room = Room::party("B3K6-ZSQB-CEJ6-7G10");
        let d = room.seal(&chat_context("chat", "a"), &json!({ "name": "سعد", "face": "x", "text": "خ".repeat(2000) }));
        assert!(d.len() < 9000); // the server keeps no longer ones
        let read = |at: &str, pid: &str| chat_news(&room, "c", &json!({ "t": "chat", "at": at, "n": 5, "pid": pid, "d": d }));
        let m = read("chat", "a").unwrap();
        assert!(m["m"]["name"] == "سعد" && m["m"]["face"] == "" && m["m"]["n"] == 5);
        assert!(read("main", "a").is_none() && read("chat", "b").is_none());
        let log = chat_news(&room, "c", &json!({ "t": "chat-log", "at": "chat", "more": true, "list": [{ "n": 1, "pid": "a", "d": "?" }, { "n": 2, "pid": "a", "d": d }] })).unwrap();
        assert!(log["list"].as_array().unwrap().len() == 1 && log["first"] == 1 && log["more"] == true);
        assert!(chat_news(&room, "c", &json!({ "t": "else", "at": "chat" })).is_none());
    }
}
