//! The servers' way out: a Wisp server (as Tidemark's relay, `tm-relay`, speaks it) that carries only what a Minecraft
//! server needs. A guest's DNS questions (UDP to port 53) are answered for the allowed names only (`dns`); a TCP
//! connection goes to an address the edge gave in one of those answers, or to an allowed name, and only on the allowed
//! ports; nothing reaches an address inside the edge's networks. Everything else is refused (`BLOCKED`).

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tm_relay_proto::{Extension, Packet, StreamKind, extension, reason};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep_until, timeout};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

use crate::dns;
use crate::limits::{Limits, Pace, take_all};

const WAIT: Duration = Duration::from_secs(10);
const UDP_IDLE: Duration = Duration::from_secs(120);
const READ_SIZE: usize = 32 * 1024;
/// How many TCP DATA packets of a stream the client may send before the edge's next CONTINUE.
const BUFFER: u32 = 128;

/// What the servers may reach.
pub struct Policy {
    /// names (and the names under them) a guest may look up and connect to
    pub domains: Vec<String>,
    /// the TCP ports a guest may connect to
    pub ports: Vec<u16>,
    /// where the allowed questions are sent
    pub resolver: SocketAddr,
    /// say which names were refused (what a server needed that is not allowed)
    pub verbose: bool,
}

/// The domains a Minecraft server is fetched from and authenticates its players with.
pub const DOMAINS: &[&str] = &[
    // Mojang: the versions, server jars, libraries; players' sessions and profiles
    "mojang.com",
    "minecraft.net",
    "minecraftservices.com",
    "minecraft-services.net",
    // Paper, Folia, Velocity; Purpur; Fabric; Quilt; Forge; NeoForge; BungeeCord
    "papermc.io",
    "purpurmc.org",
    "fabricmc.net",
    "quiltmc.org",
    "minecraftforge.net",
    "neoforged.net",
    "md-5.net",
    // mods and plugins
    "modrinth.com",
    "geysermc.org",
    // Maven Central, which loaders and plugins fetch libraries from
    "maven.apache.org",
    "repo1.maven.org",
];

impl Policy {
    pub fn standard(resolver: SocketAddr) -> Policy {
        Policy {
            domains: DOMAINS.iter().map(|d| (*d).to_owned()).collect(),
            ports: vec![80, 443],
            resolver,
            verbose: false,
        }
    }
}

/// An address inside a machine or its networks (as `tm-relay` refuses them).
fn is_inside(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => {
            let o = a.octets();
            a.is_loopback()
                || a.is_private()
                || a.is_link_local()
                || a.is_unspecified()
                || a.is_broadcast()
                || a.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && o[1] & 0xc0 == 64)
        }
        IpAddr::V6(a) => {
            let first = a.segments()[0];
            a.is_loopback()
                || a.is_unspecified()
                || a.is_multicast()
                || first & 0xfe00 == 0xfc00
                || first & 0xffc0 == 0xfe80
                || a.to_ipv4_mapped()
                    .is_some_and(|v4| is_inside(IpAddr::V4(v4)))
        }
    }
}

/// What a session's guests were given in DNS answers: the addresses they may connect to, and the names the allowed
/// names' answers point to (CNAME), which they may look up and connect to as well.
#[derive(Default)]
struct Answers {
    addresses: HashSet<IpAddr>,
    names: HashSet<String>,
}
type Given = Arc<Mutex<Answers>>;

/// Whether the session may look up and connect to `name`.
fn name_allowed(job: &Job, name: &str) -> bool {
    dns::allowed(&job.policy.domains, name)
        || job
            .given
            .lock()
            .unwrap()
            .names
            .contains(name.trim_end_matches('.').to_ascii_lowercase().as_str())
}

/// A page's Wisp connection, until it closes. `v2`: the page asked for Wisp v2.
pub async fn connection<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    ws: WebSocketStream<S>,
    policy: Arc<Policy>,
    v2: bool,
    limits: Arc<Limits>,
) -> Result<(), String> {
    // (the bytes a second this page's servers may move out)
    let pace = Arc::new(Pace::new(limits.config.wisp_bytes));
    let (mut sink, mut source) = ws.split();
    let (out, mut outgoing) = mpsc::channel::<Vec<u8>>(256);
    let writer = tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if sink.send(Message::Binary(message.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    let mut confirm = false;
    if v2 {
        let extensions = vec![
            Extension {
                id: extension::UDP,
                data: Vec::new(),
            },
            Extension {
                id: extension::OPEN_CONFIRMATION,
                data: Vec::new(),
            },
        ];
        let _ = out
            .send(
                Packet::Info {
                    major: 2,
                    minor: 1,
                    extensions,
                }
                .encode(),
            )
            .await;
        let answer = match timeout(WAIT, source.next()).await {
            Ok(Some(Ok(Message::Binary(b)))) => b,
            _ => return Err("the client did not answer the handshake".into()),
        };
        match Packet::decode(&answer) {
            Ok(Packet::Info { extensions, .. }) => {
                confirm = extensions
                    .iter()
                    .any(|e| e.id == extension::OPEN_CONFIRMATION);
            }
            _ => {
                let _ = out
                    .send(
                        Packet::Close {
                            stream: 0,
                            reason: reason::INCOMPATIBLE_EXTENSIONS,
                        }
                        .encode(),
                    )
                    .await;
                drop(out);
                let _ = writer.await;
                return Err("the client's handshake is not Wisp v2's".into());
            }
        }
    }
    let _ = out
        .send(
            Packet::Continue {
                stream: 0,
                buffer: BUFFER,
            }
            .encode(),
        )
        .await;

    let given: Given = Arc::new(Mutex::new(Answers::default()));
    let (done, mut ended) = mpsc::unbounded_channel::<u32>();
    let mut streams: HashMap<u32, mpsc::UnboundedSender<Vec<u8>>> = HashMap::new();
    loop {
        tokio::select! {
            message = source.next() => {
                let data = match message {
                    Some(Ok(Message::Binary(b))) => b,
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => continue,
                };
                match Packet::decode(&data) {
                    Ok(Packet::Connect { stream, kind, port, host }) => {
                        if stream == 0 || streams.contains_key(&stream) {
                            continue;
                        }
                        let (to_stream, from_client) = mpsc::unbounded_channel();
                        streams.insert(stream, to_stream);
                        let job = Job {
                            id: stream,
                            host: host.to_owned(),
                            port,
                            from_client,
                            out: out.clone(),
                            confirm,
                            policy: policy.clone(),
                            given: given.clone(),
                            pace: pace.clone(),
                            limits: limits.clone(),
                        };
                        let done = done.clone();
                        tokio::spawn(async move {
                            let (id, out) = (job.id, job.out.clone());
                            let why = match kind {
                                StreamKind::Tcp => tcp_stream(job).await,
                                StreamKind::Udp => dns_stream(job).await,
                            };
                            if let Some(why) = why {
                                let _ = out.send(Packet::Close { stream: id, reason: why }.encode()).await;
                            }
                            let _ = done.send(id);
                        });
                    }
                    Ok(Packet::Data { stream, data }) => {
                        if let Some(s) = streams.get(&stream) {
                            let _ = s.send(data.to_vec());
                        }
                    }
                    Ok(Packet::Close { stream, .. }) => {
                        streams.remove(&stream);
                    }
                    _ => {}
                }
            }
            Some(stream) = ended.recv() => {
                streams.remove(&stream);
            }
        }
    }
    drop(streams);
    drop(out);
    let _ = writer.await;
    Ok(())
}

struct Job {
    id: u32,
    host: String,
    port: u16,
    from_client: mpsc::UnboundedReceiver<Vec<u8>>,
    out: mpsc::Sender<Vec<u8>>,
    confirm: bool,
    policy: Arc<Policy>,
    given: Given,
    pace: Arc<Pace>,
    limits: Arc<Limits>,
}

/// Where a TCP stream may go, or why not.
async fn destinations(job: &Job) -> Result<Vec<SocketAddr>, u8> {
    if !job.policy.ports.contains(&job.port) {
        return Err(reason::BLOCKED);
    }
    if let Ok(ip) = job.host.parse::<IpAddr>() {
        if is_inside(ip) || !job.given.lock().unwrap().addresses.contains(&ip) {
            return Err(reason::BLOCKED);
        }
        return Ok(vec![SocketAddr::new(ip, job.port)]);
    }
    if !name_allowed(job, &job.host) {
        return Err(reason::BLOCKED);
    }
    match timeout(WAIT, tokio::net::lookup_host((job.host.as_str(), job.port))).await {
        Err(_) => Err(reason::TIMED_OUT),
        Ok(Err(_)) => Err(reason::UNREACHABLE),
        Ok(Ok(all)) => {
            let allowed: Vec<SocketAddr> = all.filter(|a| !is_inside(a.ip())).collect();
            if allowed.is_empty() {
                Err(reason::BLOCKED)
            } else {
                Ok(allowed)
            }
        }
    }
}

/// A TCP stream until it ends. Some(reason): the CLOSE to send; None: the client closed it.
async fn tcp_stream(mut job: Job) -> Option<u8> {
    let addresses = match destinations(&job).await {
        Ok(a) => a,
        Err(why) => return Some(why),
    };
    let mut failure = reason::UNREACHABLE;
    let mut socket = None;
    for address in addresses {
        match timeout(WAIT, TcpStream::connect(address)).await {
            Ok(Ok(s)) => {
                socket = Some(s);
                break;
            }
            Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                failure = reason::REFUSED
            }
            Ok(Err(_)) => failure = reason::UNREACHABLE,
            Err(_) => failure = reason::TIMED_OUT,
        }
    }
    let Some(socket) = socket else {
        return Some(failure);
    };
    let _ = socket.set_nodelay(true);
    let more = Packet::Continue {
        stream: job.id,
        buffer: BUFFER,
    }
    .encode();
    if job.confirm && job.out.send(more.clone()).await.is_err() {
        return None;
    }
    let (mut from_destination, mut to_destination) = socket.into_split();
    let mut buf = vec![0u8; READ_SIZE];
    let mut taken = 0u32;
    loop {
        tokio::select! {
            read = from_destination.read(&mut buf) => match read {
                Ok(0) => return Some(reason::VOLUNTARY),
                Ok(n) => {
                    take_all(&[&job.pace, &job.limits.total], n).await;
                    if job.out.send(Packet::Data { stream: job.id, data: &buf[..n] }.encode()).await.is_err() {
                        return None;
                    }
                }
                Err(_) => return Some(reason::NETWORK_ERROR),
            },
            data = job.from_client.recv() => match data {
                None => return None,
                Some(data) => {
                    take_all(&[&job.pace, &job.limits.total], data.len()).await;
                    if to_destination.write_all(&data).await.is_err() {
                        return Some(reason::NETWORK_ERROR);
                    }
                    taken += 1;
                    if taken >= BUFFER / 2 {
                        taken = 0;
                        if job.out.send(more.clone()).await.is_err() {
                            return None;
                        }
                    }
                }
            },
        }
    }
}

/// A UDP stream: DNS only (port 53), the allowed questions sent to the resolver, the rest answered "no such name".
async fn dns_stream(mut job: Job) -> Option<u8> {
    if job.port != 53 {
        return Some(reason::BLOCKED);
    }
    let local = if job.policy.resolver.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    };
    let Ok(socket) = UdpSocket::bind(local).await else {
        return Some(reason::NETWORK_ERROR);
    };
    if socket.connect(job.policy.resolver).await.is_err() {
        return Some(reason::UNREACHABLE);
    }
    if job.confirm
        && job
            .out
            .send(
                Packet::Continue {
                    stream: job.id,
                    buffer: BUFFER,
                }
                .encode(),
            )
            .await
            .is_err()
    {
        return None;
    }
    let mut buf = vec![0u8; 65536];
    let mut idle_until = Instant::now() + UDP_IDLE;
    loop {
        tokio::select! {
            received = socket.recv(&mut buf) => {
                if let Ok(n) = received {
                    idle_until = Instant::now() + UDP_IDLE;
                    {
                        let mut given = job.given.lock().unwrap();
                        given.addresses.extend(dns::addresses(&buf[..n]));
                        given.names.extend(dns::cname_targets(&buf[..n]));
                    }
                    if job.out.send(Packet::Data { stream: job.id, data: &buf[..n] }.encode()).await.is_err() {
                        return None;
                    }
                }
            }
            data = job.from_client.recv() => match data {
                None => return None,
                Some(data) => {
                    idle_until = Instant::now() + UDP_IDLE;
                    match dns::question(&data) {
                        Some((name, _)) if name_allowed(&job, &name) => {
                            let _ = socket.send(&data).await;
                        }
                        Some((name, _)) => {
                            if job.policy.verbose {
                                eprintln!("[edge] wisp: refused the name {name}");
                            }
                            if let Some(no) = dns::refuse(&data)
                                && job.out.send(Packet::Data { stream: job.id, data: &no }.encode()).await.is_err()
                            {
                                return None;
                            }
                        }
                        None => {}
                    }
                }
            },
            _ = sleep_until(idle_until) => return Some(reason::VOLUNTARY),
        }
    }
}
