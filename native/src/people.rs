//! Who one is on the server: signing in with Google through the usual browser, the username, and friends.
use crate::Ui;
use crate::secure;
use crate::signal::{Incoming, Signal};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc::UnboundedSender, oneshot};

/// What the server said about this person and the others.
#[derive(Default)]
pub struct Known {
    pub you: Value,
    pub friends: Vec<Value>,
    pub connected: bool,
}

/// From others, so only what is expected passes.
fn person(v: &Value) -> Option<Value> {
    let text = |k: &str, max: usize| v[k].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(max).collect::<String>();
    let (uid, face, state) = (text("uid", 32), text("face", 32), text("state", 6));
    if !crate::vault::is_face_key(&uid) {
        return None;
    }
    let face = if crate::vault::is_face_key(&face) { face } else { String::new() };
    Some(json!({ "uid": uid, "handle": text("handle", 20), "name": text("name", 32), "face": face, "state": state, "online": v["online"] == true }))
}

impl Known {
    /// Whether anything worth showing changed.
    pub fn hear(&mut self, m: &Value) -> bool {
        match m["t"].as_str() {
            Some("hello") => {
                self.connected = true;
                self.you = m["you"].clone();
                self.friends = m["friends"].as_array().map(|l| l.iter().filter_map(person).collect()).unwrap_or_default();
            }
            Some("me") => self.you = m["you"].clone(),
            Some("person") => {
                let Some(p) = person(&m["person"]) else { return false };
                match self.friends.iter_mut().find(|f| f["uid"] == p["uid"]) {
                    Some(f) => *f = p,
                    None => self.friends.push(p),
                }
            }
            Some("gone") => self.friends.retain(|f| f["uid"] != m["uid"]),
            _ => return false,
        }
        true
    }
    pub fn show(&self) -> Value {
        json!({ "handle": self.you["handle"].as_str().unwrap_or(""), "list": self.friends, "connected": self.connected })
    }
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

/// The standing connection of someone who is signed in.
pub struct People {
    tx: UnboundedSender<Value>,
    waiting: Waiting,
    pub known: Arc<Mutex<Known>>,
    task: tokio::task::JoinHandle<()>,
}
/// Asks the server something without keeping `People` borrowed.
#[derive(Clone)]
pub struct Asker(UnboundedSender<Value>, Waiting);

impl People {
    /// The interface hears `people` whenever something changed; `said` hears every message, and Null when the session no longer counts.
    pub fn start(server: &str, session: &str, ui: Ui, said: impl Fn(&Value) + Send + 'static) -> People {
        let mut signal = Signal::connect(format!("{server}/people"), format!("shoof1, {session}"));
        let (tx, waiting, known) = (signal.tx.clone(), Waiting::default(), Arc::new(Mutex::new(Known::default())));
        let (w, k) = (waiting.clone(), known.clone());
        let task = tokio::spawn(async move {
            while let Some(m) = signal.rx.recv().await {
                let m = match m {
                    Incoming::Message(m) => m,
                    Incoming::Fatal(_) => return said(&Value::Null),
                };
                if m["t"] == "re" {
                    if let Some(answer) = m["n"].as_u64().and_then(|n| w.lock().unwrap().remove(&n)) {
                        let _ = answer.send(m);
                    }
                    continue;
                }
                let news = {
                    let mut known = k.lock().unwrap();
                    known.hear(&m).then(|| known.show())
                };
                if let Some(news) = news {
                    ui("people", news);
                }
                said(&m);
            }
        });
        People { tx, waiting, known, task }
    }
    pub fn asker(&self) -> Asker {
        Asker(self.tx.clone(), self.waiting.clone())
    }
}
impl Drop for People {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Asker {
    /// None: the server did not answer.
    pub async fn ask(&self, mut question: Value) -> Option<Value> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.1.lock().unwrap().insert(n, tx);
        question["n"] = n.into();
        let _ = self.0.send(question);
        let answer = tokio::time::timeout(Duration::from_secs(8), rx).await.ok().and_then(Result::ok);
        self.1.lock().unwrap().remove(&n);
        answer
    }
}

// ---- Signing in ----

async fn guest(server: &str) -> Option<(Signal, bool)> {
    let mut signal = Signal::connect(format!("{server}/people"), "shoof1".into());
    match tokio::time::timeout(Duration::from_secs(8), signal.rx.recv()).await {
        Ok(Some(Incoming::Message(m))) if m["t"] == "open" => Some((signal, m["google"] == true)),
        _ => None,
    }
}
/// Whether this server lets people in with Google. None: it does not answer, or is too old to know.
pub async fn ready(server: &str) -> Option<bool> {
    guest(server).await.map(|(_, google)| google)
}

fn web(server: &str) -> String {
    server.replacen("ws", "http", 1)
}

/// The one request that belongs to this attempt; browsers also knock for icons, or without saying anything.
async fn knock(mut stream: TcpStream, state: &str, done: &str) -> Option<String> {
    let mut data = Vec::new();
    let read = async {
        let mut part = [0u8; 2048];
        while !data.windows(4).any(|w| w == b"\r\n\r\n") && data.len() < 16_384 {
            match stream.read(&mut part).await {
                Ok(n) if n > 0 => data.extend_from_slice(&part[..n]),
                _ => break,
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(5), read).await;
    let ticket = ticket(&String::from_utf8_lossy(&data), state);
    let answer = match ticket {
        Some(_) => format!("HTTP/1.1 302 Found\r\nLocation: {done}\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
    };
    let _ = stream.write_all(answer.as_bytes()).await;
    let _ = stream.shutdown().await;
    ticket
}
fn ticket(request: &str, state: &str) -> Option<String> {
    let query = request.strip_prefix("GET /?")?.split_whitespace().next()?;
    let get = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name)?.strip_prefix('='));
    let ticket = get("ticket")?;
    (get("state")? == state && ticket.len() == 64 && ticket.bytes().all(|b| b.is_ascii_hexdigit())).then(|| ticket.to_string())
}

/// Sends the usual browser to Google and waits for it to come back. Dropping this gives up.
/// Answers with `{token, you, picture}`. Errors: silent (no server), off (no Google there), late, no.
pub async fn sign_in(server: &str, lang: &str, open: impl FnOnce(&str)) -> Result<Value, &'static str> {
    if !ready(server).await.ok_or("silent")? {
        return Err("off");
    }
    let door = TcpListener::bind("127.0.0.1:0").await.map_err(|_| "no")?;
    let port = door.local_addr().map_err(|_| "no")?.port();
    let (verifier, state) = (secure::random_hex(), secure::random_hex()[..32].to_string());
    use sha2::Digest;
    let challenge = secure::hex(&sha2::Sha256::digest(verifier.as_bytes()));
    let (web, lang) = (web(server), if lang == "en" { "en" } else { "ar" });
    open(&format!("{web}/sign-in?port={port}&challenge={challenge}&state={state}&lang={lang}"));
    let done = format!("{web}/signed-in?lang={lang}");
    let (found, mut tickets) = tokio::sync::mpsc::channel(1);
    let wait = async {
        loop {
            tokio::select! {
                Ok((stream, _)) = door.accept() => {
                    let (found, state, done) = (found.clone(), state.clone(), done.clone());
                    tokio::spawn(async move {
                        if let Some(t) = knock(stream, &state, &done).await {
                            let _ = found.send(t).await;
                        }
                    });
                }
                Some(t) = tickets.recv() => return t,
            }
        }
    };
    let ticket = tokio::time::timeout(Duration::from_secs(600), wait).await.map_err(|_| "late")?;
    let (mut signal, _) = guest(server).await.ok_or("silent")?;
    let _ = signal.tx.send(json!({ "t": "ticket", "ticket": ticket, "verifier": verifier }));
    match tokio::time::timeout(Duration::from_secs(10), signal.rx.recv()).await {
        Ok(Some(Incoming::Message(m))) if m["t"] == "session" => Ok(m),
        _ => Err("no"),
    }
}

/// Opens a web address in the browser this person uses.
pub fn browse(address: &str) {
    if !address.starts_with("https://") && !(cfg!(feature = "testing") && address.starts_with("http://127.0.0.1:")) {
        return;
    }
    use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    use windows::core::{HSTRING, w};
    let r = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(address), None, None, SW_SHOWNORMAL) };
    if r.0 as usize <= 32 {
        crate::log::line(&format!("the browser did not open: {}", r.0 as usize));
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[test]
    fn tickets() {
        let (t, s) = ("a".repeat(64), "b".repeat(32));
        assert_eq!(ticket(&format!("GET /?ticket={t}&state={s} HTTP/1.1\r\nHost: x\r\n\r\n"), &s), Some(t.clone()));
        for bad in [format!("GET /?ticket={t}&state=c HTTP/1.1"), format!("GET /?ticket=a&state={s} HTTP/1.1"), format!("POST /?ticket={t}&state={s}"), "GET /favicon.ico HTTP/1.1".into(), String::new()] {
            assert_eq!(ticket(&bad, &s), None, "{bad}");
        }
        assert_eq!((web("wss://a.b"), web("ws://127.0.0.1:1")), ("https://a.b".into(), "http://127.0.0.1:1".into()));
    }
    #[test]
    fn friends() {
        let p = |uid: &str, online: bool| json!({ "uid": uid.repeat(32), "handle": "h", "name": "n", "face": "http://x", "state": "friend", "online": online });
        let mut k = Known::default();
        assert!(k.hear(&json!({ "t": "hello", "you": { "handle": "me" }, "friends": [p("a", false), { "uid": "x" }] })));
        assert!(k.friends.len() == 1 && k.friends[0]["face"] == "");
        assert!(k.hear(&json!({ "t": "person", "person": p("a", true) })) && k.friends.len() == 1 && k.friends[0]["online"] == true);
        assert!(k.hear(&json!({ "t": "person", "person": p("b", true) })) && k.friends.len() == 2);
        assert!(k.hear(&json!({ "t": "gone", "uid": "a".repeat(32) })) && k.show()["list"].as_array().unwrap().len() == 1);
        assert!(!k.hear(&json!({ "t": "kept" })));
    }
}
