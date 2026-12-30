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
    let one = |x: &Value| json!({ "id": x["id"], "name": room_name(room, &x["d"]) });
    list.as_array().map(|l| l.iter().map(one).collect::<Vec<_>>()).filter(|l| !l.is_empty()).unwrap_or_else(|| vec![json!({ "id": "main", "name": "" })]).into()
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
                        ui("presence", json!({ "code": code, "name": room_name(&room, &m["name"]), "icon": room_name(&room, &m["icon"]), "rooms": places(&room, &m["rooms"]), "you": me, "people": people, "online": online }));
                    }
                    Some(Incoming::Message(m)) if m["t"] == "removed" => ui("presence", json!({ "code": code, "banned": true })),
                    Some(Incoming::Message(_)) => {}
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
}
