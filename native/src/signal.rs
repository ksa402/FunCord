//! Connection to the signaling server, with automatic reconnection.
use futures_util::{SinkExt, StreamExt, stream::FuturesUnordered};
use serde_json::Value;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};

pub enum Incoming {
    Message(Value),
    /// The server refused us for good: 4001 replaced, 4003 unauthorized, 4008 full, 4010 rejected.
    Fatal(u16),
}

pub struct Signal {
    pub rx: UnboundedReceiver<Incoming>,
    pub tx: UnboundedSender<Value>,
}

enum End {
    Fatal(u16),
    Lost { was_open: bool },
    Dropped,
}

impl Signal {
    /// Ends when `tx` and all its clones are dropped, after sending what was queued.
    pub fn connect(url: String, protocols: String) -> Signal {
        Signal::connect_to(Arc::new(Mutex::new(url)), protocols)
    }
    /// The address may change meanwhile; the next connection uses the new one.
    pub fn connect_to(url: Arc<Mutex<String>>, protocols: String) -> Signal {
        let (tx, mut outgoing) = unbounded_channel::<Value>();
        let (incoming, rx) = unbounded_channel();
        tokio::spawn(async move {
            let mut delay = 300;
            loop {
                let to = url.lock().unwrap().clone();
                let end = session(&to, &protocols, &mut outgoing, &incoming).await;
                crate::log::line(&format!("server connection: {}", match &end { End::Fatal(c) => format!("refused {c}"), End::Lost { .. } => "lost".into(), End::Dropped => "closed".into() }));
                match end {
                    End::Dropped => return,
                    End::Fatal(code) => return drop(incoming.send(Incoming::Fatal(code))),
                    End::Lost { was_open } => {
                        if was_open {
                            delay = 300;
                        }
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                        delay = (delay * 2).min(15_000);
                        // Whatever was queued while offline refers to a session that no longer exists.
                        while outgoing.try_recv().is_ok() {}
                        if outgoing.is_closed() || incoming.is_closed() {
                            return;
                        }
                    }
                }
            }
        });
        Signal { rx, tx }
    }
}

/// Connects to whichever address answers first. A home where IPv6 or one route is dead, or a lost first
/// packet, would otherwise cost seconds each time.
async fn reach(mut to: Vec<SocketAddr>) -> std::io::Result<TcpStream> {
    to.sort_by_key(|a| a.is_ipv6());
    to.truncate(6);
    let n = to.len() as u64;
    let mut tries: FuturesUnordered<_> = to.iter().chain(&to).enumerate().map(|(i, a)| (i as u64 * 250 + if i as u64 >= n { 500 } else { 0 }, *a)).map(|(wait, a)| async move {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        TcpStream::connect(a).await
    }).collect();
    let mut last = std::io::Error::other("no address");
    while let Some(r) = tries.next().await {
        match r {
            Ok(s) => return Ok(s),
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[cfg(test)]
#[tokio::test]
async fn a_dead_route_costs_little() {
    let real = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let keep = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (dead, start) = ("192.0.2.1:443".parse().unwrap(), std::time::Instant::now());
    assert!(reach(vec![dead, keep.local_addr().unwrap()]).await.is_ok());
    assert!(start.elapsed() < Duration::from_millis(800), "{:?}", start.elapsed());
    assert!(reach(vec![real]).await.is_err()); // nobody listens there any more
}

async fn session(url: &str, protocols: &str, outgoing: &mut UnboundedReceiver<Value>, incoming: &UnboundedSender<Incoming>) -> End {
    const LOST: End = End::Lost { was_open: false };
    let Ok(mut request) = url.into_client_request() else { return LOST };
    request.headers_mut().insert("Sec-WebSocket-Protocol", protocols.parse().unwrap());
    let start = std::time::Instant::now();
    let connect = async {
        let uri = request.uri();
        let host = uri.host().unwrap_or("").trim_matches(['[', ']']).to_string();
        let port = uri.port_u16().unwrap_or(if uri.scheme_str() == Some("ws") { 80 } else { 443 });
        let stream = reach(tokio::net::lookup_host((host, port)).await?.collect()).await?;
        let _ = stream.set_nodelay(true);
        anyhow::Ok(tokio_tungstenite::client_async_tls(request, stream).await?.0)
    };
    let mut ws = match tokio::time::timeout(Duration::from_secs(6), connect).await {
        Ok(Ok(ws)) => ws,
        Ok(Err(e)) => {
            crate::log::line(&format!("server not reached after {} ms: {e:#}", start.elapsed().as_millis()));
            return LOST;
        }
        Err(_) => {
            crate::log::line("server does not answer");
            return LOST;
        }
    };
    if start.elapsed() > Duration::from_secs(1) {
        crate::log::line(&format!("server reached only after {} ms", start.elapsed().as_millis()));
    }
    let mut beat = tokio::time::interval(Duration::from_secs(25));
    beat.reset();
    let (mut alive, mut was_open) = (true, false);
    loop {
        tokio::select! {
            m = ws.next() => match m {
                Some(Ok(Message::Text(t))) => {
                    alive = true;
                    was_open = true;
                    if t.as_str() != "pong" && let Ok(v) = serde_json::from_str(&t) && incoming.send(Incoming::Message(v)).is_err() {
                        return End::Dropped;
                    }
                }
                Some(Ok(Message::Close(Some(f)))) if [4001, 4003, 4008, 4010].contains(&u16::from(f.code)) => return End::Fatal(f.code.into()),
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return End::Lost { was_open },
                Some(Ok(_)) => {}
            },
            v = outgoing.recv() => match v {
                Some(v) => if ws.send(Message::text(v.to_string())).await.is_err() { return End::Lost { was_open } },
                None => {
                    let _ = ws.close(None).await;
                    return End::Dropped;
                }
            },
            _ = beat.tick() => {
                if !alive || ws.send(Message::text("ping")).await.is_err() { return End::Lost { was_open } }
                alive = false;
            }
        }
    }
}
