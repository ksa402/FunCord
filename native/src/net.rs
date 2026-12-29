//! UDP sockets, one per network interface, and public address discovery (STUN).
use anyhow::{Result, ensure};
use rand::RngCore;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::Candidate;
use tokio::net::UdpSocket;
use tokio::sync::mpsc::{Receiver, channel};
use tokio::task::JoinHandle;

/// How long a direct path gets before the way round is prepared as well.
pub const PATIENCE: Duration = Duration::from_secs(4);
const STUN: [&str; 2] = ["stun.cloudflare.com:3478", "stun.l.google.com:19302"];

pub struct Packet {
    pub local: SocketAddr,
    pub from: SocketAddr,
    pub at: Instant,
    pub data: Vec<u8>,
}

/// Stand-ins for the two ends of a relay (a range reserved for testing, never routed).
const RELAY_ENDS: [([u8; 4], u16); 2] = [([198, 18, 77, 1], 1000), ([198, 18, 77, 2], 1000)];

pub struct Net {
    tx: tokio::sync::mpsc::Sender<Packet>,
    relay: Option<(SocketAddr, SocketAddr, crate::relay::Relay)>,
    sockets: Vec<(SocketAddr, Arc<UdpSocket>)>,
    pub rx: Receiver<Packet>,
    tasks: Vec<JoinHandle<()>>,
    stun_id: [u8; 12],
    found: Vec<SocketAddr>,
    priority: Option<(SocketAddr, SocketAddr, Option<crate::wifi::Priority>)>,
    #[cfg(feature = "testing")]
    link: Option<std::sync::Mutex<Link>>,
}

impl Net {
    pub async fn open() -> Result<Net> {
        let (tx, rx) = channel(16384);
        let (mut sockets, mut tasks) = (vec![], vec![]);
        for i in if_addrs::get_if_addrs()? {
            let ip = i.ip();
            let usable = match ip {
                IpAddr::V4(a) => !a.is_loopback() && !a.is_link_local(),
                IpAddr::V6(a) => a.segments()[0] & 0xe000 == 0x2000, // global addresses only
            };
            if !usable || sockets.len() >= 10 {
                continue;
            }
            let Ok(raw) = std::net::UdpSocket::bind((ip, 0)) else { continue };
            grow_buffers(&raw);
            raw.set_nonblocking(true)?;
            let socket = Arc::new(UdpSocket::from_std(raw)?);
            let local = socket.local_addr()?;
            let (tx, reader) = (tx.clone(), socket.clone());
            #[cfg(feature = "testing")]
            let link = Link::from_env();
            tasks.push(tokio::spawn(async move {
                let mut buffer = vec![0u8; 2048];
                loop {
                    match reader.recv_from(&mut buffer).await {
                        Ok((n, from)) => {
                            #[cfg(feature = "testing")]
                            if let Some(link) = &link {
                                if let Some(wait) = link.lock().unwrap().pass(n) {
                                    let (tx, data) = (tx.clone(), buffer[..n].to_vec());
                                    tokio::spawn(async move {
                                        tokio::time::sleep(wait).await;
                                        let _ = tx.send(Packet { local, from, at: Instant::now(), data }).await;
                                    });
                                }
                                continue;
                            }
                            if tx.send(Packet { local, from, at: Instant::now(), data: buffer[..n].to_vec() }).await.is_err() {
                                return;
                            }
                        }
                        // Windows reports an unreachable peer here; the socket is still fine.
                        Err(_) => tokio::time::sleep(Duration::from_millis(1)).await,
                    }
                }
            }));
            sockets.push((local, socket));
        }
        ensure!(!sockets.is_empty(), "no network connection");
        let mut stun_id = [0u8; 12];
        rand::rng().fill_bytes(&mut stun_id);
        let net = Net {
            tx,
            relay: None,
            sockets,
            rx,
            tasks,
            stun_id,
            found: vec![],
            priority: None,
            #[cfg(feature = "testing")]
            link: Link::from_env(),
        };
        Ok(net)
    }

    pub fn hosts(&self) -> impl Iterator<Item = Candidate> + '_ {
        self.sockets.iter().filter_map(|(a, _)| Candidate::host(*a, "udp").ok())
    }

    /// Adds the way round through the server. Both computers call this with the same `id`.
    pub fn open_relay(&mut self, server: &str, id: &str, first: bool) -> Option<Candidate> {
        let (me, other) = (RELAY_ENDS[!first as usize].into(), RELAY_ENDS[first as usize].into());
        let tx = self.tx.clone();
        let relay = crate::relay::Relay::open(server, id, first, move |p| {
            let _ = tx.try_send(Packet { local: me, from: other, at: Instant::now(), data: p.to_vec() });
        });
        self.relay = Some((me, other, relay));
        Candidate::relayed(me, me, "udp").ok()
    }

    pub fn send(&self, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        if let Some((me, other, relay)) = &self.relay
            && (from == *me || to == *other)
        {
            if (from, to) == (*me, *other) {
                relay.send(data);
            }
            return;
        }
        #[cfg(feature = "testing")]
        if std::env::var("NO_DIRECT").is_ok() {
            return;
        }
        let Some((_, socket)) = self.sockets.iter().find(|(a, _)| *a == from) else { return };
        #[cfg(feature = "testing")]
        if let Some(link) = &self.link {
            if let Some(wait) = link.lock().unwrap().pass(data.len()) {
                let (socket, data) = (socket.clone(), data.to_vec());
                tokio::spawn(async move {
                    tokio::time::sleep(wait).await;
                    let _ = socket.send_to(&data, to).await;
                });
            }
            return;
        }
        let _ = socket.try_send_to(data, to);
    }

    /// Call with the route in use; repeated calls cost nothing.
    pub fn prioritise(&mut self, from: SocketAddr, to: SocketAddr) {
        if self.priority.as_ref().is_some_and(|(f, t, _)| (*f, *t) == (from, to)) {
            return;
        }
        let Some((_, socket)) = self.sockets.iter().find(|(a, _)| *a == from) else { return };
        self.priority = Some((from, to, crate::wifi::Priority::new(&**socket, to)));
    }

    /// Asks public servers how this computer looks from outside. Replies arrive through `rx`.
    pub fn discover(&mut self) {
        let mut request = vec![0u8, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42];
        request.extend(self.stun_id);
        let sockets = self.sockets.clone();
        self.tasks.push(tokio::spawn(async move {
            let mut servers: Vec<SocketAddr> = vec![];
            for name in STUN {
                if let Ok(list) = tokio::net::lookup_host(name).await {
                    let list: Vec<_> = list.collect();
                    servers.extend(list.iter().find(|a| a.is_ipv4()));
                    servers.extend(list.iter().find(|a| a.is_ipv6()));
                }
            }
            for wait in [200, 500, 1500, 0] {
                for (local, socket) in &sockets {
                    for s in servers.iter().filter(|s| s.is_ipv4() == local.is_ipv4()) {
                        let _ = socket.send_to(&request, s).await;
                    }
                }
                tokio::time::sleep(Duration::from_millis(wait)).await;
            }
        }));
    }

    /// If this packet answers `discover`, returns a newly learned public candidate.
    /// Outer `None`: the packet is ordinary traffic.
    pub fn discovered(&mut self, p: &Packet) -> Option<Option<Candidate>> {
        if p.data.len() < 20 || p.data[..2] != [1, 1] || p.data[8..20] != self.stun_id {
            return None;
        }
        let public = mapped_address(&p.data)?;
        if public == p.local || self.found.contains(&public) {
            return Some(None);
        }
        self.found.push(public);
        Some(Candidate::server_reflexive(public, p.local, "udp").ok())
    }
}

/// How quickly this computer's own line answers, in milliseconds: the middle of three short questions to the
/// nearest public server. Nothing when the line is down.
pub async fn ping() -> Option<u32> {
    let mut times = vec![];
    'server: for name in STUN {
        let Some(server) = tokio::net::lookup_host(name).await.ok().and_then(|mut l| l.find(|a| a.is_ipv4())) else { continue };
        let socket = UdpSocket::bind("0.0.0.0:0").await.ok()?;
        socket.connect(server).await.ok()?;
        for _ in 0..3 {
            let mut request = [0u8, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            rand::rng().fill_bytes(&mut request[8..]);
            let asked = Instant::now();
            socket.send(&request).await.ok()?;
            let answer = async {
                let mut b = [0u8; 256];
                loop {
                    match socket.recv(&mut b).await {
                        Ok(n) if n >= 20 && b[..2] == [1, 1] && b[8..20] == request[8..] => return true, // not a late answer to an earlier one
                        Ok(_) => {}
                        Err(_) => return false,
                    }
                }
            };
            if let Ok(true) = tokio::time::timeout(Duration::from_millis(1000), answer).await {
                times.push(asked.elapsed().as_millis().max(1) as u32);
            } else if times.is_empty() {
                continue 'server; // some networks block one of them
            }
        }
        break;
    }
    times.sort();
    times.get(times.len() / 2).copied()
}

impl Drop for Net {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

fn mapped_address(d: &[u8]) -> Option<SocketAddr> {
    let mut at = 20;
    while at + 4 <= d.len() {
        let (kind, len) = (u16::from_be_bytes([d[at], d[at + 1]]), u16::from_be_bytes([d[at + 2], d[at + 3]]) as usize);
        let v = d.get(at + 4..at + 4 + len)?;
        if kind == 0x20 && len >= 8 {
            let port = u16::from_be_bytes([v[2], v[3]]) ^ 0x2112;
            let mask = &d[4..20]; // cookie followed by the transaction id
            return if v[1] == 1 {
                let ip: [u8; 4] = std::array::from_fn(|i| v[4 + i] ^ mask[i]);
                Some((ip, port).into())
            } else if len >= 20 {
                let ip: [u8; 16] = std::array::from_fn(|i| v[4 + i] ^ mask[i]);
                Some((ip, port).into())
            } else {
                None
            };
        }
        at += 4 + len.div_ceil(4) * 4;
    }
    None
}

fn grow_buffers(socket: &std::net::UdpSocket) {
    use std::os::windows::io::AsRawSocket;
    use windows::Win32::Networking::WinSock::{SO_RCVBUF, SO_SNDBUF, SOCKET, SOL_SOCKET, setsockopt};
    let size = (4i32 << 20).to_ne_bytes();
    for option in [SO_RCVBUF, SO_SNDBUF] {
        unsafe { setsockopt(SOCKET(socket.as_raw_socket() as usize), SOL_SOCKET, option, Some(&size)) };
    }
}

/// FUNCORD_NET="rtt_ms,loss,mbps[,wifi[,queue_ms]]" (wifi=1: jitter and short stalls, as on a busy Wi-Fi; wifi=2: everything is lost for 0.8 s every 5 s) makes this process's traffic, both ways, behave like a real internet path.
#[cfg(feature = "testing")]
struct Link {
    rtt: f64,
    loss: f64,
    mbps: f64,
    wifi: bool,
    cuts: bool,
    queue: f64,
    free: Instant,
    stall: Instant,
}
#[cfg(feature = "testing")]
impl Link {
    fn from_env() -> Option<std::sync::Mutex<Link>> {
        let v: Vec<f64> = std::env::var("FUNCORD_NET").ok()?.split(',').filter_map(|x| x.parse().ok()).collect();
        Some(std::sync::Mutex::new(Link { rtt: *v.first()?, loss: *v.get(1)?, mbps: *v.get(2)?, wifi: v.get(3) == Some(&1.0), cuts: v.get(3) == Some(&2.0), queue: *v.get(4).unwrap_or(&150.0), free: Instant::now(), stall: Instant::now() + Duration::from_secs(3) }))
    }
    fn pass(&mut self, bytes: usize) -> Option<Duration> {
        let now = Instant::now();
        if self.wifi && now > self.stall {
            // Nothing passes for a moment, then everything that waited arrives at once.
            self.free = self.free.max(now + Duration::from_millis(rand::random_range(40..260)));
            self.stall = now + Duration::from_millis(rand::random_range(700..4000));
        }
        if self.cuts && std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() % 5000 < 800 {
            return None;
        }
        let start = self.free.max(now);
        if rand::random::<f64>() < self.loss || start - now > Duration::from_secs_f64((self.queue + if self.wifi { 260.0 } else { 0.0 }) / 1000.0) {
            return None;
        }
        self.free = start + Duration::from_secs_f64(bytes as f64 * 8.0 / self.mbps / 1e6);
        Some(self.free - now + Duration::from_secs_f64(self.rtt / 2000.0))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    #[tokio::test]
    async fn measures_the_line() {
        let ms = ping().await.unwrap();
        println!("{ms} ms");
        assert!((1..1000).contains(&ms));
    }
    #[tokio::test]
    async fn finds_public_address() {
        let mut net = Net::open().await.unwrap();
        net.discover();
        let end = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(p) = net.rx.recv().await {
                if let Some(Some(c)) = net.discovered(&p) {
                    return c;
                }
            }
            unreachable!()
        });
        assert_ne!(end.await.unwrap().addr().port(), 0);
    }
}
