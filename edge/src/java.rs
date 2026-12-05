//! Java Edition players. A client's first packet (Handshake) names the address the player typed: the edge takes the
//! server's name from it and carries the connection, from its first byte, through the tunnel of the tab that holds the
//! name. A name no tab holds now is answered by the edge itself: "offline" in the server list, and the same words as
//! the reason when a player tries to join.

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

use crate::frame::{CLOSE_END, KIND_JAVA};
use crate::limits::Limits;
use crate::registry::{Lookup, Registry, valid};

/// How long a client may take with its handshake (and the edge's own answers).
const WAIT: Duration = Duration::from_secs(10);
/// The most bytes of a handshake packet (an address of 255 characters, Forge's marks after it).
const HANDSHAKE_MAX: usize = 2048;

pub const OFFLINE: &str =
    "This server is offline: its host has not started it, or has closed its browser tab.";
pub const UNKNOWN: &str = "There is no server at this address.";

#[derive(Debug, PartialEq, Eq)]
pub struct Handshake {
    pub protocol: i32,
    pub address: String,
    pub next: i32,
}

/// A VarInt at the start of `b` and its length; None: `b` ends before it does. Err: longer than 5 bytes.
fn varint(b: &[u8]) -> Result<Option<(i32, usize)>, ()> {
    let mut value: u32 = 0;
    for i in 0..5 {
        let Some(&byte) = b.get(i) else {
            return Ok(None);
        };
        value |= ((byte & 0x7f) as u32) << (7 * i);
        if byte & 0x80 == 0 {
            return Ok(Some((value as i32, i + 1)));
        }
    }
    Err(())
}

fn put_varint(out: &mut Vec<u8>, v: i32) {
    let mut v = v as u32;
    loop {
        if v & !0x7f == 0 {
            out.push(v as u8);
            return;
        }
        out.push((v & 0x7f) as u8 | 0x80);
        v >>= 7;
    }
}

/// A packet: its length, then `id` and `body`.
fn packet(id: i32, body: &[u8]) -> Vec<u8> {
    let mut inner = Vec::new();
    put_varint(&mut inner, id);
    inner.extend_from_slice(body);
    let mut out = Vec::new();
    put_varint(&mut out, inner.len() as i32);
    out.extend_from_slice(&inner);
    out
}

fn string(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    put_varint(&mut out, s.len() as i32);
    out.extend_from_slice(s.as_bytes());
    out
}

/// Packets read off a connection, with what was read past the last one kept.
struct Packets {
    buf: Vec<u8>,
}

impl Packets {
    /// The next packet's id and body; None: the connection ended or sent what is not a packet.
    async fn next<R: AsyncRead + Unpin>(
        &mut self,
        r: &mut R,
        max: usize,
    ) -> io::Result<Option<(i32, Vec<u8>)>> {
        loop {
            match varint(&self.buf) {
                Err(()) => return Ok(None),
                Ok(Some((len, n))) => {
                    let len = len as usize;
                    if len == 0 || len > max {
                        return Ok(None);
                    }
                    if self.buf.len() >= n + len {
                        let body: Vec<u8> = self.buf.drain(..n + len).skip(n).collect();
                        let Ok(Some((id, m))) = varint(&body) else {
                            return Ok(None);
                        };
                        return Ok(Some((id, body[m..].to_vec())));
                    }
                }
                Ok(None) => {}
            }
            let mut chunk = [0u8; 1024];
            let got = r.read(&mut chunk).await?;
            if got == 0 {
                return Ok(None);
            }
            self.buf.extend_from_slice(&chunk[..got]);
        }
    }
}

/// The handshake in a packet's body (id 0).
pub fn parse_handshake(body: &[u8]) -> Option<Handshake> {
    let (protocol, a) = varint(body).ok()??;
    let (len, b) = varint(&body[a..]).ok()??;
    let start = a + b;
    let end = start.checked_add(usize::try_from(len).ok()?)?;
    let address = std::str::from_utf8(body.get(start..end)?).ok()?.to_owned();
    let _port = body.get(end..end + 2)?;
    let (next, c) = varint(&body[end + 2..]).ok()??;
    (end + 2 + c == body.len()).then_some(Handshake {
        protocol,
        address,
        next,
    })
}

/// The server's name in the address a player typed, if it is one of `domain`'s: Forge's marks after a NUL and a final
/// dot taken off, any case.
pub fn name_of(address: &str, domain: &str) -> Option<String> {
    let host = address
        .split('\0')
        .next()?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let name = host.strip_suffix(domain)?.strip_suffix('.')?;
    (!name.contains('.') && valid(name)).then(|| name.to_owned())
}

/// Serve Java Edition players from `listener`.
pub async fn serve(
    listener: TcpListener,
    registry: Arc<Registry>,
    domain: Arc<str>,
    limits: Arc<Limits>,
    verbose: bool,
) -> io::Result<()> {
    loop {
        let (tcp, peer) = listener.accept().await?;
        // (an address beyond its limits is closed at once)
        let Some(admitted) = limits.java.admit(peer.ip()) else {
            continue;
        };
        let (registry, domain) = (registry.clone(), domain.clone());
        tokio::spawn(async move {
            let _admitted = admitted;
            let _ = tcp.set_nodelay(true);
            if let Err(e) = player(tcp, peer, registry, domain, verbose).await
                && verbose
            {
                eprintln!("[edge] java {peer}: {e}");
            }
        });
    }
}

async fn player(
    mut tcp: TcpStream,
    peer: SocketAddr,
    registry: Arc<Registry>,
    domain: Arc<str>,
    verbose: bool,
) -> io::Result<()> {
    let mut packets = Packets { buf: Vec::new() };
    // (a client from before 1.7 asks its legacy ping with 0xFE: not one of ours)
    let Some((0, body)) = timeout(WAIT, packets.next(&mut tcp, HANDSHAKE_MAX))
        .await
        .map_err(|_| io::Error::other("no handshake in time"))??
    else {
        return Ok(());
    };
    let Some(handshake) = parse_handshake(&body) else {
        return Ok(());
    };
    let name = name_of(&handshake.address, &domain);
    let lookup = name
        .as_deref()
        .map_or(Lookup::Unknown, |n| registry.lookup(n));
    if verbose {
        eprintln!(
            "[edge] java {peer}: {:?} (next state {}) -> {}",
            handshake.address,
            handshake.next,
            match &lookup {
                Lookup::Online(_) => "online",
                Lookup::Offline => "offline",
                Lookup::Unknown => "unknown",
            }
        );
    }
    match lookup {
        Lookup::Online(host) => {
            // (the handshake again, as the client sent it, then what came after it)
            let mut first = packet(0, &body);
            first.extend_from_slice(&packets.buf);
            let name = name.unwrap_or_default();
            let Some((to_tab, mut from_tab)) = host.open(KIND_JAVA, &name, &peer.to_string()).await
            else {
                return answer(tcp, packets, &handshake, OFFLINE).await;
            };
            let (mut read, mut write) = tcp.into_split();
            let up = async {
                if !to_tab.send(&first).await {
                    return;
                }
                let mut buf = vec![0u8; 32 * 1024];
                loop {
                    match read.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => {
                            if !to_tab.send(&buf[..n]).await {
                                return;
                            }
                        }
                    }
                }
            };
            let down = async {
                while let Some(data) = from_tab.recv().await {
                    if write.write_all(&data).await.is_err() {
                        return;
                    }
                    from_tab.written(data.len()).await;
                }
                let _ = write.shutdown().await;
            };
            tokio::select! {
                () = up => {}
                () = down => {}
            }
            to_tab.close(CLOSE_END).await;
            Ok(())
        }
        Lookup::Offline => answer(tcp, packets, &handshake, OFFLINE).await,
        Lookup::Unknown => answer(tcp, packets, &handshake, UNKNOWN).await,
    }
}

/// The edge's own answer: the status (`text` as the server's description) and its ping, or `text` as the reason a
/// player cannot join.
async fn answer(
    mut tcp: TcpStream,
    mut packets: Packets,
    handshake: &Handshake,
    text: &str,
) -> io::Result<()> {
    let run = async {
        if handshake.next == 1 {
            let Some((0, _)) = packets.next(&mut tcp, 16).await? else {
                return Ok(());
            };
            let status = serde_json::json!({
                "version": { "name": "Shulker", "protocol": handshake.protocol },
                "players": { "max": 0, "online": 0 },
                "description": { "text": text },
            });
            tcp.write_all(&packet(0, &string(&status.to_string())))
                .await?;
            if let Some((1, payload)) = packets.next(&mut tcp, 16).await? {
                tcp.write_all(&packet(1, &payload)).await?;
            }
        } else {
            let reason = serde_json::json!({ "text": text });
            tcp.write_all(&packet(0, &string(&reason.to_string())))
                .await?;
        }
        tcp.shutdown().await
    };
    timeout(WAIT, run)
        .await
        .map_err(|_| io::Error::other("answer: no time"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn handshake(protocol: i32, address: &str, next: i32) -> Vec<u8> {
        let mut body = Vec::new();
        put_varint(&mut body, protocol);
        body.extend_from_slice(&string(address));
        body.extend_from_slice(&25565u16.to_be_bytes());
        put_varint(&mut body, next);
        packet(0, &body)
    }

    #[test]
    fn varints_as_the_protocol_writes_them() {
        for (v, bytes) in [
            (0, vec![0x00]),
            (1, vec![0x01]),
            (127, vec![0x7f]),
            (128, vec![0x80, 0x01]),
            (25565, vec![0xdd, 0xc7, 0x01]),
            (-1, vec![0xff, 0xff, 0xff, 0xff, 0x0f]),
        ] {
            let mut out = Vec::new();
            put_varint(&mut out, v);
            assert_eq!(out, bytes);
            assert_eq!(varint(&bytes), Ok(Some((v, bytes.len()))));
        }
        assert_eq!(varint(&[0x80]), Ok(None));
        assert_eq!(varint(&[0x80; 6]), Err(()));
    }

    #[test]
    fn the_name_is_taken_from_the_address() {
        let d = "shulker.munenick.me";
        assert_eq!(
            name_of("k3x9q2.shulker.munenick.me", d).as_deref(),
            Some("k3x9q2")
        );
        assert_eq!(
            name_of("K3X9Q2.Shulker.Munenick.Me.", d).as_deref(),
            Some("k3x9q2")
        );
        assert_eq!(
            name_of("k3x9q2.shulker.munenick.me\0FML3\0", d).as_deref(),
            Some("k3x9q2")
        );
        assert_eq!(name_of("shulker.munenick.me", d), None);
        assert_eq!(name_of("a.b.shulker.munenick.me", d), None);
        assert_eq!(name_of("k3x9q2.example.org", d), None);
        assert_eq!(name_of("xshulker.munenick.me", d), None);
        assert_eq!(name_of("www.shulker.munenick.me", d), None);
    }

    #[test]
    fn a_handshake_is_read_whole() {
        let bytes = handshake(775, "k3x9q2.shulker.munenick.me", 2);
        let (len, n) = varint(&bytes).unwrap().unwrap();
        assert_eq!(n + len as usize, bytes.len());
        let (id, m) = varint(&bytes[n..]).unwrap().unwrap();
        assert_eq!(id, 0);
        assert_eq!(
            parse_handshake(&bytes[n + m..]),
            Some(Handshake {
                protocol: 775,
                address: "k3x9q2.shulker.munenick.me".into(),
                next: 2
            })
        );
        assert_eq!(parse_handshake(&bytes[n + m..bytes.len() - 1]), None);
    }
}
