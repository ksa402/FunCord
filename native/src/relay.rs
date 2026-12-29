//! The way round when two networks allow no direct path: packets travel over HTTPS through the signaling
//! server. They are already encrypted between the two computers; the server only passes them on.
use futures_util::{SinkExt, StreamExt};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};

/// Packets are sent in bundles, which costs the server far less.
const BUNDLE: Duration = Duration::from_millis(20);
/// About a third of a second at 25 Mbps. Beyond this packets are dropped, as on any full connection.
const MOST_WAITING: usize = 1 << 20;

pub struct Relay {
    waiting: Arc<Mutex<Vec<u8>>>,
    task: JoinHandle<()>,
}

impl Relay {
    /// Both ends open the same `id`, one as the first side. `arrived` gets every packet of the other end.
    pub fn open(server: &str, id: &str, first: bool, arrived: impl Fn(&[u8]) + Send + Sync + 'static) -> Relay {
        let waiting: Arc<Mutex<Vec<u8>>> = Default::default();
        let out = waiting.clone();
        let url = format!("{server}/relay/{id}/{}", if first { "a" } else { "b" });
        let task = tokio::spawn(async move {
            for _ in 0..3 {
                let Ok(mut request) = url.as_str().into_client_request() else { return };
                request.headers_mut().insert("Sec-WebSocket-Protocol", "shoof1".parse().unwrap());
                if let Ok(Ok((ws, _))) = tokio::time::timeout(Duration::from_secs(8), tokio_tungstenite::connect_async(request)).await {
                    crate::log::line("relay open");
                    let (mut sink, mut stream) = ws.split();
                    let send = async {
                        let mut turn = tokio::time::interval(BUNDLE);
                        turn.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        loop {
                            turn.tick().await;
                            let bundle = std::mem::take(&mut *out.lock().unwrap());
                            for part in parts(&bundle) {
                                if sink.send(Message::binary(part.to_vec())).await.is_err() {
                                    return;
                                }
                            }
                        }
                    };
                    let receive = async {
                        while let Some(Ok(m)) = stream.next().await {
                            match m {
                                Message::Binary(b) => unpack(&b, &arrived),
                                Message::Close(f) => return crate::log::line(&format!("relay closed: {:?}", f.map(|f| u16::from(f.code)))),
                                _ => {}
                            }
                        }
                    };
                    tokio::select! { _ = send => {}, _ = receive => {} }
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        Relay { waiting, task }
    }

    pub fn send(&self, packet: &[u8]) {
        let mut w = self.waiting.lock().unwrap();
        if w.len() < MOST_WAITING && packet.len() <= u16::MAX as usize {
            w.extend((packet.len() as u16).to_le_bytes());
            w.extend(packet);
        }
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Cuts a bundle between packets into messages the server accepts.
fn parts(mut b: &[u8]) -> Vec<&[u8]> {
    let mut out = vec![];
    while !b.is_empty() {
        let mut end = 0;
        while end + 2 <= b.len() {
            let next = end + 2 + u16::from_le_bytes([b[end], b[end + 1]]) as usize;
            if next > b.len() || (next > 200_000 && end > 0) {
                break;
            }
            end = next;
        }
        if end == 0 {
            break;
        }
        out.push(&b[..end]);
        b = &b[end..];
    }
    out
}

fn unpack(mut b: &[u8], arrived: &impl Fn(&[u8])) {
    while b.len() >= 2 {
        let n = u16::from_le_bytes([b[0], b[1]]) as usize;
        let Some(p) = b.get(2..2 + n) else { return };
        arrived(p);
        b = &b[2 + n..];
    }
}

/// Lets the web page's own voice connection use a relay: it talks to a local port that stands for the other computer.
pub struct Bridge {
    _relay: Arc<Relay>,
    task: JoinHandle<()>,
    pub address: SocketAddr,
}

impl Bridge {
    pub async fn open(server: &str, id: &str, first: bool) -> anyhow::Result<Bridge> {
        let route = UdpSocket::bind("0.0.0.0:0").await?;
        route.connect("1.1.1.1:443").await?; // sends nothing, only picks the interface in use
        let socket = Arc::new(UdpSocket::bind((route.local_addr()?.ip(), 0)).await?);
        let address = socket.local_addr()?;
        // The page tries from several ports; the first one that speaks is used for good.
        let page: Arc<Mutex<Option<SocketAddr>>> = Default::default();
        let (out, to) = (socket.clone(), page.clone());
        let relay = Arc::new(Relay::open(server, id, first, move |p| {
            if let Some(a) = *to.lock().unwrap() {
                let _ = out.try_send_to(p, a);
            }
        }));
        let r = relay.clone();
        let task = tokio::spawn(async move {
            let mut buffer = [0u8; 2048];
            loop {
                match socket.recv_from(&mut buffer).await {
                    Ok((n, from)) if from.ip() == address.ip() && *page.lock().unwrap().get_or_insert(from) == from => r.send(&buffer[..n]),
                    Ok(_) => {}
                    Err(_) => tokio::time::sleep(Duration::from_millis(1)).await,
                }
            }
        });
        Ok(Bridge { _relay: relay, task, address })
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[test]
    fn bundles() {
        let packets: Vec<Vec<u8>> = (0..400).map(|i| vec![i as u8; 1 + i * 3]).collect();
        let mut bundle = vec![];
        for p in &packets {
            bundle.extend((p.len() as u16).to_le_bytes());
            bundle.extend(p);
        }
        let got = std::cell::RefCell::new(vec![]);
        let parts = parts(&bundle);
        assert!(parts.len() > 1 && parts.iter().all(|p| p.len() <= 200_000));
        parts.iter().for_each(|p| unpack(p, &|x: &[u8]| got.borrow_mut().push(x.to_vec())));
        assert_eq!(*got.borrow(), packets);
        unpack(&[5, 0, 1], &|_: &[u8]| panic!("a cut packet is not a packet"));
    }
}
