//! Bedrock Edition's NetherNet (Bedrock 26.60 and later; RakNet is `bedrock`). A client asks the server, over HTTP or
//! HTTPS on TCP 19132, about it (`GET /v1/join`) and how to connect (`POST /v1/join/{id}` with its WebRTC offer; the
//! answer comes back), then connects over WebRTC (UDP) to the address the answer names.
//!
//! - Signaling: the edge reads each request, takes the server's name from the address the player typed (TLS's server
//!   name, or the Host header), and carries it through the tunnel of the tab that holds the name (a stream of kind 3:
//!   the request's bytes to the guest's TCP 19132, the response's back). In the answer, the candidates (the addresses
//!   the server can be reached at) are replaced by one: the edge's own WebRTC port. A name no tab holds is answered by
//!   the edge: its info says so (which the client shows in its list), and a join is refused.
//! - Media: the first packet from a client is ICE's STUN check, whose USERNAME begins with the answer's ICE user name:
//!   that says which answer, and so which tab and which port of the guest. The client's address is then carried
//!   through the tunnel (a stream of kind 4: the guest's port, then each datagram its length then its bytes, both ways)
//!   until it is idle. ICE, DTLS and the game's data stay end to end: the edge reads none of them.

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::mpsc;
use tokio::time::timeout;

use crate::bedrock::Advert;
use crate::frame::{CLOSE_END, KIND_SIGNAL, KIND_WEBRTC};
use crate::host::Host;
use crate::java::{OFFLINE, UNKNOWN, name_of};
use crate::limits::Limits;
use crate::registry::{Lookup, Registry};

const WAIT: Duration = Duration::from_secs(30);
const HEAD_MAX: usize = 16 * 1024;
const BODY_MAX: usize = 256 * 1024;
/// How long an answer's ICE user name stays good for the client's first check.
const PENDING: Duration = Duration::from_secs(120);
/// A client's media with no packet either way for this long is let go.
const IDLE: Duration = Duration::from_secs(30);
/// Datagrams of one client waiting for the tunnel: beyond, they are dropped (it is UDP).
const QUEUE: usize = 512;

/// An answer given: who holds its server, and the guest's port it names.
#[derive(Clone)]
struct Pending {
    host: Arc<Host>,
    name: String,
    port: u16,
    until: Instant,
}

/// The edge's WebRTC port, and the answers it was put in.
pub struct Media {
    /// the address the answers name (the edge's public address and its WebRTC port)
    pub public: SocketAddr,
    pending: Mutex<HashMap<String, Pending>>,
}

impl Media {
    pub fn new(public: SocketAddr) -> Arc<Media> {
        Arc::new(Media {
            public,
            pending: Mutex::new(HashMap::new()),
        })
    }

    fn remember(&self, ufrag: String, p: Pending) {
        let mut pending = self.pending.lock().unwrap();
        let now = Instant::now();
        pending.retain(|_, v| v.until > now);
        pending.insert(ufrag, p);
    }

    fn find(&self, ufrag: &str) -> Option<Pending> {
        let pending = self.pending.lock().unwrap();
        pending
            .get(ufrag)
            .filter(|p| p.until > Instant::now())
            .cloned()
    }
}

pub struct Context {
    pub registry: Arc<Registry>,
    pub domain: Arc<str>,
    pub limits: Arc<Limits>,
    pub media: Arc<Media>,
    pub advert: Arc<Advert>,
    pub verbose: bool,
}

/// The answer `sdp` with its candidates replaced by `public`; and its ICE user name, and the guest's UDP port its
/// first UDP candidate names. None: not an answer with both.
pub fn rewrite_answer(sdp: &str, public: SocketAddr) -> Option<(String, String, u16)> {
    let eol = if sdp.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = sdp.split(eol).collect();
    let ufrag = lines
        .iter()
        .find_map(|l| l.strip_prefix("a=ice-ufrag:"))?
        .trim()
        .to_owned();
    let mut port = None;
    for l in &lines {
        // a=candidate:FOUNDATION COMPONENT TRANSPORT PRIORITY ADDRESS PORT typ TYPE ...
        if let Some(c) = l.strip_prefix("a=candidate:") {
            let f: Vec<&str> = c.split_whitespace().collect();
            if f.len() >= 6 && f[2].eq_ignore_ascii_case("udp") && f[1] == "1" {
                // (an IPv4 address first, else any)
                let p: u16 = f[5].parse().ok()?;
                if f[4].contains('.') {
                    port = Some(p);
                    break;
                }
                port.get_or_insert(p);
            }
        }
    }
    let port = port?;
    let mut out = Vec::with_capacity(lines.len());
    let mut placed = false;
    for l in &lines {
        if l.starts_with("a=candidate:") {
            if !placed {
                out.push(format!(
                    "a=candidate:1 1 udp 2130706431 {} {} typ host",
                    public.ip(),
                    public.port()
                ));
                placed = true;
            }
            continue;
        }
        out.push((*l).to_owned());
    }
    Some((out.join(eol), ufrag, port))
}

/// The ICE user name of the answer a STUN binding request `b` checks (its USERNAME's first part).
pub fn stun_ufrag(b: &[u8]) -> Option<&str> {
    if b.len() < 20 || b[0..2] != [0x00, 0x01] || b[4..8] != [0x21, 0x12, 0xa4, 0x42] {
        return None;
    }
    let len = u16::from_be_bytes([b[2], b[3]]) as usize;
    let attrs = b.get(20..20 + len)?;
    let mut at = 0;
    while at + 4 <= attrs.len() {
        let kind = u16::from_be_bytes([attrs[at], attrs[at + 1]]);
        let n = u16::from_be_bytes([attrs[at + 2], attrs[at + 3]]) as usize;
        let value = attrs.get(at + 4..at + 4 + n)?;
        if kind == 0x0006 {
            let username = std::str::from_utf8(value).ok()?;
            return username.split(':').next();
        }
        at += 4 + n.div_ceil(4) * 4;
    }
    None
}

/// An HTTP message read: its first line, its headers, its body.
struct Message {
    first: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Message {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// More read from `r` into `buf` until it has `want` bytes.
async fn fill<R: AsyncRead + Unpin>(r: &mut R, buf: &mut Vec<u8>, want: usize) -> io::Result<()> {
    let mut chunk = [0u8; 4096];
    while buf.len() < want {
        let n = r.read(&mut chunk).await?;
        if n == 0 {
            return Err(io::Error::other("ended in a body"));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(())
}

/// The next message in `buf` (more read from `r` as needed); None: the connection ended before one began.
async fn read_message<R: AsyncRead + Unpin>(
    r: &mut R,
    buf: &mut Vec<u8>,
    to_end: bool,
) -> io::Result<Option<Message>> {
    let mut chunk = [0u8; 4096];
    let end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > HEAD_MAX {
            return Err(io::Error::other("a head too large"));
        }
        let n = r.read(&mut chunk).await?;
        if n == 0 {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::other("ended in a head"))
            };
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..end]).into_owned();
    buf.drain(..end + 4);
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("").to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| {
            let (k, v) = l.split_once(':')?;
            Some((k.trim().to_owned(), v.trim().to_owned()))
        })
        .collect();
    let mut m = Message {
        first,
        headers,
        body: Vec::new(),
    };
    let chunked = m
        .header("transfer-encoding")
        .is_some_and(|v| v.eq_ignore_ascii_case("chunked"));
    let length = m
        .header("content-length")
        .and_then(|v| v.parse::<usize>().ok());
    if chunked {
        loop {
            let line_end = loop {
                if let Some(i) = buf.windows(2).position(|w| w == b"\r\n") {
                    break i;
                }
                let have = buf.len();
                fill(r, buf, have + 1).await?;
            };
            let size = usize::from_str_radix(
                String::from_utf8_lossy(&buf[..line_end])
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim(),
                16,
            )
            .map_err(|_| io::Error::other("a bad chunk"))?;
            buf.drain(..line_end + 2);
            fill(r, buf, size + 2).await?;
            m.body.extend_from_slice(&buf[..size]);
            buf.drain(..size + 2);
            if size == 0 || m.body.len() > BODY_MAX {
                break;
            }
        }
    } else if let Some(n) = length {
        if n > BODY_MAX {
            return Err(io::Error::other("a body too large"));
        }
        fill(r, buf, n).await?;
        m.body = buf.drain(..n).collect();
    } else if to_end {
        // (a response without a length: its body is the rest)
        loop {
            let n = r.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.len() > BODY_MAX {
                return Err(io::Error::other("a body too large"));
            }
        }
        m.body = std::mem::take(buf);
    }
    Ok(Some(m))
}

fn response(status: &str, kind: &str, body: &[u8], close: bool) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: {}\r\n\r\n",
        body.len(),
        if close { "close" } else { "keep-alive" }
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

/// Serve Bedrock's signaling on `listener` (TCP): HTTPS when `tls` is given and the client begins with TLS, else HTTP.
pub async fn serve_signaling(
    listener: TcpListener,
    tls: Option<tokio_rustls::TlsAcceptor>,
    ctx: Arc<Context>,
) -> io::Result<()> {
    loop {
        let (tcp, peer) = listener.accept().await?;
        let Some(admitted) = ctx.limits.signaling.admit(peer.ip()) else {
            continue;
        };
        let (ctx, tls) = (ctx.clone(), tls.clone());
        tokio::spawn(async move {
            let _admitted = admitted;
            let _ = tcp.set_nodelay(true);
            let mut first = [0u8; 1];
            let is_tls =
                matches!(timeout(WAIT, tcp.peek(&mut first)).await, Ok(Ok(1))) && first[0] == 0x16;
            let r = match (is_tls, tls) {
                (true, Some(acceptor)) => match timeout(WAIT, acceptor.accept(tcp)).await {
                    Ok(Ok(stream)) => {
                        let sni = stream.get_ref().1.server_name().map(str::to_owned);
                        connection(stream, sni, peer, &ctx).await
                    }
                    Ok(Err(e)) => Err(io::Error::other(format!("TLS: {e}"))),
                    Err(_) => Err(io::Error::other("TLS: no handshake in time")),
                },
                (true, None) => Err(io::Error::other("TLS, which this edge does not serve here")),
                (false, _) => connection(tcp, None, peer, &ctx).await,
            };
            if let Err(e) = r
                && ctx.verbose
            {
                eprintln!("[edge] signaling {peer}: {e}");
            }
        });
    }
}

async fn connection<S: AsyncRead + AsyncWrite + Unpin>(
    mut io: S,
    sni: Option<String>,
    peer: SocketAddr,
    ctx: &Context,
) -> io::Result<()> {
    let mut buf = Vec::new();
    loop {
        let Some(req) = timeout(WAIT, read_message(&mut io, &mut buf, false))
            .await
            .map_err(|_| io::Error::other("no request in time"))??
        else {
            return Ok(());
        };
        let close = req
            .header("connection")
            .is_some_and(|v| v.eq_ignore_ascii_case("close"))
            || req.first.ends_with("HTTP/1.0");
        let mut parts = req.first.split(' ');
        let (method, path) = (
            parts.next().unwrap_or(""),
            parts.next().unwrap_or("").to_owned(),
        );
        let typed = sni
            .clone()
            .or_else(|| req.header("host").map(str::to_owned))
            .unwrap_or_default();
        // (the port the player typed is not the name's)
        let host = match typed.rsplit_once(':') {
            Some((h, p)) if p.bytes().all(|b| b.is_ascii_digit()) && !h.contains(':') => {
                h.to_owned()
            }
            _ => typed.clone(),
        };
        let name = name_of(&host, &ctx.domain);
        let lookup = name
            .as_deref()
            .map_or(Lookup::Unknown, |n| ctx.registry.lookup(n));
        if ctx.verbose {
            eprintln!(
                "[edge] signaling {peer}: {method} {path} {typed:?}{} -> {}",
                if sni.is_some() { " (TLS)" } else { "" },
                match &lookup {
                    Lookup::Online(_) => "online",
                    Lookup::Offline => "offline",
                    Lookup::Unknown => "unknown",
                }
            );
        }
        let out = match lookup {
            Lookup::Online(h) => match forward(
                &h,
                name.as_deref().unwrap_or(""),
                peer,
                method,
                &path,
                &req,
                ctx,
            )
            .await
            {
                Ok(bytes) => bytes,
                Err(e) => {
                    if ctx.verbose {
                        eprintln!("[edge] signaling {peer}: the server: {e}");
                    }
                    response("502 Bad Gateway", "text/plain", OFFLINE.as_bytes(), true)
                }
            },
            other => {
                let text = if matches!(other, Lookup::Offline) {
                    OFFLINE
                } else {
                    UNKNOWN
                };
                if method == "GET" && path == "/v1/join" {
                    // (what the server list shows: the reason, as the server's name)
                    let info = serde_json::json!({
                        "name": text,
                        "protocol": ctx.advert.protocol,
                        "version": ctx.advert.version,
                        "level": "Shulker",
                        "players": 0,
                        "maxPlayers": 0,
                        "gameType": 0,
                    });
                    response(
                        "200 OK",
                        "application/json",
                        info.to_string().as_bytes(),
                        close,
                    )
                } else {
                    response(
                        "503 Service Unavailable",
                        "text/plain",
                        text.as_bytes(),
                        close,
                    )
                }
            }
        };
        io.write_all(&out).await?;
        io.flush().await?;
        if close {
            let _ = io.shutdown().await;
            return Ok(());
        }
    }
}

/// The request carried to the server `host` holds, and its response, as the client is to have it.
async fn forward(
    host: &Arc<Host>,
    name: &str,
    peer: SocketAddr,
    method: &str,
    path: &str,
    req: &Message,
    ctx: &Context,
) -> io::Result<Vec<u8>> {
    let (to_tab, mut from_tab) = host
        .open(KIND_SIGNAL, name, &peer.to_string())
        .await
        .ok_or_else(|| io::Error::other("the tab took no stream"))?;
    // (one request a connection to the server: it ends with its response)
    let mut out = format!("{}\r\n", req.first).into_bytes();
    for (k, v) in &req.headers {
        if ![
            "connection",
            "keep-alive",
            "content-length",
            "transfer-encoding",
            "proxy-connection",
        ]
        .iter()
        .any(|h| k.eq_ignore_ascii_case(h))
        {
            out.extend_from_slice(format!("{k}: {v}\r\n").as_bytes());
        }
    }
    out.extend_from_slice(
        format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            req.body.len()
        )
        .as_bytes(),
    );
    out.extend_from_slice(&req.body);
    if !to_tab.send(&out).await {
        return Err(io::Error::other("the tab is gone"));
    }
    // the response, to its end
    let mut got = Vec::new();
    let read = async {
        while let Some(data) = from_tab.recv().await {
            got.extend_from_slice(&data);
            from_tab.written(data.len()).await;
            if got.len() > HEAD_MAX + BODY_MAX {
                break;
            }
        }
    };
    let _ = timeout(WAIT, read).await;
    to_tab.close(CLOSE_END).await;
    let mut cursor = std::io::Cursor::new(got);
    let mut rest = Vec::new();
    let res = read_message(&mut cursor, &mut rest, true)
        .await?
        .ok_or_else(|| io::Error::other("no response"))?;
    let status = res
        .first
        .split_once(' ')
        .map(|x| x.1)
        .unwrap_or("502 Bad Gateway")
        .to_owned();
    let kind = res
        .header("content-type")
        .unwrap_or("application/octet-stream")
        .to_owned();
    let mut body = res.body;
    if method == "POST" && path.starts_with("/v1/join/") && status.starts_with('2') {
        let sdp = String::from_utf8_lossy(&body).into_owned();
        match rewrite_answer(&sdp, ctx.media.public) {
            Some((rewritten, ufrag, port)) => {
                if ctx.verbose {
                    eprintln!(
                        "[edge] signaling {peer}: an answer for {name}: ICE {ufrag}, the guest's UDP {port}"
                    );
                }
                ctx.media.remember(
                    ufrag,
                    Pending {
                        host: host.clone(),
                        name: name.to_owned(),
                        port,
                        until: Instant::now() + PENDING,
                    },
                );
                body = rewritten.into_bytes();
            }
            None if ctx.verbose => {
                eprintln!("[edge] signaling {peer}: an answer with no UDP candidate: {sdp:.80}")
            }
            None => {}
        }
    }
    let close = req
        .header("connection")
        .is_some_and(|v| v.eq_ignore_ascii_case("close"));
    Ok(response(&status, &kind, &body, close))
}

/// Carry Bedrock players' WebRTC media on `socket` (UDP) to the tabs.
pub async fn serve_media(socket: UdpSocket, ctx: Arc<Context>) -> io::Result<()> {
    let socket = Arc::new(socket);
    let mut flows: HashMap<SocketAddr, mpsc::Sender<Vec<u8>>> = HashMap::new();
    let (ended_tx, mut ended) = mpsc::unbounded_channel::<SocketAddr>();
    let mut buf = vec![0u8; 65536];
    loop {
        tokio::select! {
            received = socket.recv_from(&mut buf) => {
                let (n, from) = received?;
                let datagram = &buf[..n];
                if let Some(flow) = flows.get(&from) {
                    if let Err(mpsc::error::TrySendError::Closed(_)) = flow.try_send(datagram.to_vec()) {
                        flows.remove(&from);
                    }
                    continue;
                }
                // a new client: its first check names the answer
                let Some(ufrag) = stun_ufrag(datagram) else { continue };
                let Some(pending) = ctx.media.find(ufrag) else { continue };
                let Some(admitted) = ctx.limits.media.admit(from.ip()) else { continue };
                let Some((to_tab, from_tab)) = pending.host.open(KIND_WEBRTC, &pending.name, &from.to_string()).await
                else {
                    continue;
                };
                if ctx.verbose {
                    eprintln!("[edge] webrtc {from}: to {} (the guest's UDP {})", pending.name, pending.port);
                }
                let (tx, rx) = mpsc::channel(QUEUE);
                let _ = tx.try_send(datagram.to_vec());
                flows.insert(from, tx);
                let (socket, ended_tx) = (socket.clone(), ended_tx.clone());
                tokio::spawn(async move {
                    let _admitted = admitted;
                    flow(socket, from, pending.port, to_tab, from_tab, rx).await;
                    let _ = ended_tx.send(from);
                });
            }
            Some(gone) = ended.recv() => {
                flows.remove(&gone);
            }
        }
    }
}

/// One client's media: its datagrams to the tab (after the guest's port), the tab's back to it, until idle.
async fn flow(
    socket: Arc<UdpSocket>,
    client: SocketAddr,
    port: u16,
    to_tab: crate::host::ToTab,
    mut from_tab: crate::host::FromTab,
    mut rx: mpsc::Receiver<Vec<u8>>,
) {
    let up = async {
        if !to_tab.send(&port.to_be_bytes()).await {
            return;
        }
        loop {
            match timeout(IDLE, rx.recv()).await {
                Ok(Some(d)) => {
                    let mut framed = Vec::with_capacity(4 + d.len());
                    framed.extend_from_slice(&(d.len() as u32).to_le_bytes());
                    framed.extend_from_slice(&d);
                    if !to_tab.send(&framed).await {
                        return;
                    }
                }
                _ => return,
            }
        }
    };
    let down = async {
        let mut buf: Vec<u8> = Vec::new();
        while let Some(data) = from_tab.recv().await {
            buf.extend_from_slice(&data);
            while let Some(len) = buf
                .get(..4)
                .map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize)
            {
                if len > 65535 {
                    return;
                }
                if buf.len() < 4 + len {
                    break;
                }
                let _ = socket.send_to(&buf[4..4 + len], client).await;
                buf.drain(..4 + len);
            }
            from_tab.written(data.len()).await;
        }
    };
    tokio::select! {
        () = up => {}
        () = down => {}
    }
    to_tab.close(CLOSE_END).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = "v=0\r\no=- 987654321 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n\
m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\na=ice-ufrag:wxyz\r\na=ice-pwd:zyxw\r\n\
a=fingerprint:sha-256 11:22\r\na=identity:eyJpZHAi\r\na=setup:active\r\na=mid:0\r\n\
a=candidate:1 1 udp 2130706431 fd00::5 19132 typ host\r\n\
a=candidate:2 1 udp 2130706430 10.0.2.15 19132 typ host\r\n\
a=candidate:3 1 tcp 1518280447 10.0.2.15 9 typ host tcptype active\r\na=end-of-candidates\r\n";

    #[test]
    fn the_answers_candidates_become_the_edges() {
        let public: SocketAddr = "160.236.116.22:19133".parse().unwrap();
        let (sdp, ufrag, port) = rewrite_answer(ANSWER, public).unwrap();
        assert_eq!(ufrag, "wxyz");
        assert_eq!(port, 19132, "the IPv4 UDP candidate's");
        let candidates: Vec<&str> = sdp
            .split("\r\n")
            .filter(|l| l.starts_with("a=candidate:"))
            .collect();
        assert_eq!(
            candidates,
            vec!["a=candidate:1 1 udp 2130706431 160.236.116.22 19133 typ host"]
        );
        assert!(
            sdp.contains("a=identity:eyJpZHAi") && sdp.contains("a=fingerprint:sha-256 11:22"),
            "the rest kept"
        );
        assert!(sdp.contains("a=end-of-candidates\r\n"));
        assert!(
            rewrite_answer("v=0\r\na=ice-ufrag:x\r\n", public).is_none(),
            "no candidate"
        );
    }

    #[test]
    fn a_checks_user_name_is_read() {
        // a binding request: type, length, the cookie, a transaction id, then USERNAME "wxyz:abcd"
        let mut b = vec![0x00, 0x01, 0x00, 0x10, 0x21, 0x12, 0xa4, 0x42];
        b.extend_from_slice(&[7; 12]);
        b.extend_from_slice(&[0x00, 0x06, 0x00, 0x09]);
        b.extend_from_slice(b"wxyz:abcd");
        b.extend_from_slice(&[0, 0, 0]);
        assert_eq!(stun_ufrag(&b), Some("wxyz"));
        let mut response = b.clone();
        response[0] = 0x01;
        assert_eq!(stun_ufrag(&response), None, "only requests");
        assert_eq!(stun_ufrag(&[0x80; 40]), None);
    }

    #[tokio::test]
    async fn messages_are_read_by_length_or_in_chunks() {
        let raw = b"POST /v1/join/1 HTTP/1.1\r\nHost: a.b\r\nContent-Length: 3\r\n\r\nabcGET /v1/join HTTP/1.1\r\n\r\n";
        let mut r = &raw[..];
        let mut buf = Vec::new();
        let m = read_message(&mut r, &mut buf, false)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (m.first.as_str(), m.header("HOST"), m.body.as_slice()),
            ("POST /v1/join/1 HTTP/1.1", Some("a.b"), &b"abc"[..])
        );
        let m = read_message(&mut r, &mut buf, false)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(m.first, "GET /v1/join HTTP/1.1");
        assert!(
            read_message(&mut r, &mut buf, false)
                .await
                .unwrap()
                .is_none()
        );
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n";
        let (mut r, mut buf) = (&chunked[..], Vec::new());
        let m = read_message(&mut r, &mut buf, true).await.unwrap().unwrap();
        assert_eq!(m.body, b"abcde");
    }
}
