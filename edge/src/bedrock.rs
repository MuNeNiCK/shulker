//! Bedrock Edition players. A Bedrock client names the address the player typed only in its Login packet, which it
//! sends after RakNet's connection and the network settings (compression): so the edge answers those itself, reads the
//! Login's client data for its "ServerAddress" (as WaterdogPE routes), and from then on carries the game's batches,
//! unchanged, through the tunnel of the tab that holds the name, from the client's first (RequestNetworkSettings) on.
//! In the guest, Shulker's relay (image/relay) gives the server those batches over its own RakNet connection and drops
//! the server's NetworkSettings, which the edge has answered already. A name no tab holds is answered with a
//! Disconnect packet that says why.
//!
//! On the tunnel, a Bedrock stream carries the batches each as its length (u32, little-endian) then its bytes.

use std::io::{self, Read};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use rust_raknet::{RaknetListener, RaknetSocket, Reliability};
use tokio::time::timeout;

use crate::frame::{CLOSE_END, CLOSE_NOT_TAKEN, KIND_BEDROCK};
use crate::java::{OFFLINE, UNKNOWN, name_of};
use crate::limits::Limits;
use crate::registry::{Lookup, Registry};

const WAIT: Duration = Duration::from_secs(10);
/// The most bytes of one batch carried (a client's are far smaller).
const BATCH_MAX: usize = 8 * 1024 * 1024;

const REQUEST_NETWORK_SETTINGS: u32 = 193;
const NETWORK_SETTINGS: u32 = 143;
const LOGIN: u32 = 1;
const DISCONNECT: u32 = 5;
/// The protocols from which a batch, once compression is agreed, starts with the algorithm's id (1.20.60).
const PREFIXED_FROM: i32 = 649;

/// What the edge's NetworkSettings agree: compress the batches of at least this many bytes, with zlib (what Shulker's
/// servers use; a batch says its own algorithm, so either side reads the other's either way).
const COMPRESSION_THRESHOLD: u16 = 1;

fn varuint(b: &[u8], at: &mut usize) -> Option<u32> {
    let mut v: u32 = 0;
    for i in 0..5 {
        let byte = *b.get(*at)?;
        *at += 1;
        v |= ((byte & 0x7f) as u32) << (7 * i);
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

fn put_varuint(out: &mut Vec<u8>, mut v: u32) {
    loop {
        if v < 0x80 {
            out.push(v as u8);
            return;
        }
        out.push((v as u8 & 0x7f) | 0x80);
        v >>= 7;
    }
}

fn put_string(out: &mut Vec<u8>, s: &str) {
    put_varuint(out, s.len() as u32);
    out.extend_from_slice(s.as_bytes());
}

/// The packets in a batch's payload (after 0xFE, decompressed): each its id and body.
fn packets(payload: &[u8]) -> Option<Vec<(u32, &[u8])>> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < payload.len() {
        let len = varuint(payload, &mut at)? as usize;
        let packet = payload.get(at..at + len)?;
        at += len;
        let mut p = 0;
        let header = varuint(packet, &mut p)?;
        out.push((header & 0x3ff, &packet[p..]));
    }
    Some(out)
}

/// A batch of one packet, `id` and `body`; `prefixed`: with the "no compression" mark that agreed batches carry.
fn batch(id: u32, body: &[u8], prefixed: bool) -> Vec<u8> {
    let mut packet = Vec::new();
    put_varuint(&mut packet, id);
    packet.extend_from_slice(body);
    let mut out = vec![0xfe];
    if prefixed {
        out.push(0xff);
    }
    put_varuint(&mut out, packet.len() as u32);
    out.extend_from_slice(&packet);
    out
}

/// The client's protocol, if `b` is the batch of its RequestNetworkSettings (sent before compression).
pub fn request_network_settings(b: &[u8]) -> Option<i32> {
    let payload = b.strip_prefix(&[0xfe])?;
    let list = packets(payload)?;
    let (id, body) = list.first()?;
    if *id != REQUEST_NETWORK_SETTINGS {
        return None;
    }
    Some(i32::from_be_bytes(body.get(..4)?.try_into().ok()?))
}

/// The edge's NetworkSettings for a client of `protocol`.
pub fn network_settings(protocol: i32) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(&COMPRESSION_THRESHOLD.to_le_bytes());
    // zlib; no client throttling
    body.extend_from_slice(&0u16.to_le_bytes());
    body.push(0);
    body.push(0);
    body.extend_from_slice(&0f32.to_le_bytes());
    // (from 2259: the recovery profile, the default)
    if protocol >= 2259 {
        body.push(0);
    }
    batch(NETWORK_SETTINGS, &body, false)
}

/// The packets' payload of an agreed batch: its algorithm's id read and the payload decompressed.
fn agreed_payload(b: &[u8], protocol: i32) -> Result<Vec<u8>, String> {
    let rest = b.strip_prefix(&[0xfe]).ok_or("not a game batch")?;
    let (algorithm, data) = if protocol >= PREFIXED_FROM {
        (*rest.first().ok_or("an empty batch")?, &rest[1..])
    } else {
        (0x00, rest)
    };
    match algorithm {
        0xff => Ok(data.to_vec()),
        0x00 => {
            let mut out = Vec::new();
            flate2::read::DeflateDecoder::new(data)
                .take(BATCH_MAX as u64)
                .read_to_end(&mut out)
                .map_err(|e| format!("the batch's zlib: {e}"))?;
            Ok(out)
        }
        other => Err(format!(
            "a batch compressed by algorithm {other}, not the one agreed"
        )),
    }
}

/// The address the player typed, from the batch of the client's Login.
pub fn login_address(b: &[u8], protocol: i32) -> Result<String, String> {
    let payload = agreed_payload(b, protocol)?;
    let list = packets(&payload).ok_or("a batch that is not packets")?;
    let (_, body) = list
        .iter()
        .find(|(id, _)| *id == LOGIN)
        .ok_or("no Login where it was expected")?;
    // the protocol (big-endian), then the connection request: its length, then the identity and the client data,
    // each its length (little-endian) then its text
    let mut at = 4;
    let len = varuint(body, &mut at).ok_or("a short Login")? as usize;
    let request = body.get(at..at + len).ok_or("a short Login")?;
    let int = |b: &[u8], at: usize| -> Option<usize> {
        Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize)
    };
    let identity = int(request, 0).ok_or("a short Login")?;
    let at = 4 + identity;
    let client = int(request, at).ok_or("a short Login")?;
    let jwt = request
        .get(at + 4..at + 4 + client)
        .ok_or("a short Login")?;
    let jwt = std::str::from_utf8(jwt).map_err(|_| "a client data that is not text")?;
    let claims = jwt
        .split('.')
        .nth(1)
        .ok_or("a client data that is not a JWT")?;
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(claims.trim_end_matches('='))
        .map_err(|_| "a client data that is not base64")?;
    let claims: serde_json::Value =
        serde_json::from_slice(&claims).map_err(|_| "a client data that is not JSON")?;
    claims["ServerAddress"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "no ServerAddress".into())
}

/// A Disconnect packet's batch saying `text`, for a client of `protocol` (its layout has changed over the protocols).
pub fn disconnect(protocol: i32, text: &str) -> Vec<u8> {
    let mut body = Vec::new();
    // (the reason: unknown, a zigzag varint)
    if protocol >= 622 {
        body.push(0);
    }
    if protocol >= 975 {
        // the message is there (an optional's index)
        body.push(0);
    } else {
        // not skipped
        body.push(0);
    }
    put_string(&mut body, text);
    if protocol >= 712 {
        put_string(&mut body, text);
    }
    batch(DISCONNECT, &body, protocol >= PREFIXED_FROM)
}

fn frame(batch: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + batch.len());
    out.extend_from_slice(&(batch.len() as u32).to_le_bytes());
    out.extend_from_slice(batch);
    out
}

/// What the server list shows for the edge (one for all the servers: a client's ping names none).
pub struct Advert {
    pub name: String,
    pub protocol: u32,
    pub version: String,
}

/// Serve Bedrock Edition players on `at` (UDP), the server list showing `advert`.
pub async fn serve(
    at: SocketAddr,
    advert: Arc<Advert>,
    registry: Arc<Registry>,
    domain: Arc<str>,
    limits: Arc<Limits>,
    verbose: bool,
) -> io::Result<()> {
    let mut listener = RaknetListener::bind(&at)
        .await
        .map_err(|e| io::Error::other(format!("Bedrock on {at}: {e:?}")))?;
    // MCPE;name;protocol;version;players;max;server id;second line;game mode;1;port v4;port v6;
    let guid = listener.get_guid();
    let pong = format!(
        "MCPE;{};{};{};0;1000;{guid};Shulker;Survival;1;{};{};",
        advert.name,
        advert.protocol,
        advert.version,
        at.port(),
        at.port()
    );
    let _ = listener.set_full_motd(pong).await;
    listener.listen().await;
    loop {
        let socket = listener
            .accept()
            .await
            .map_err(|e| io::Error::other(format!("Bedrock: {e:?}")))?;
        let Ok(peer) = socket.peer_addr() else {
            continue;
        };
        let Some(admitted) = limits.bedrock.admit(peer.ip()) else {
            let _ = socket.close().await;
            continue;
        };
        let (registry, domain) = (registry.clone(), domain.clone());
        tokio::spawn(async move {
            let _admitted = admitted;
            if let Err(e) = player(&socket, peer, registry, domain, verbose).await
                && verbose
            {
                eprintln!("[edge] bedrock {peer}: {e}");
            }
            let _ = socket.close().await;
        });
    }
}

async fn recv(socket: &RaknetSocket) -> Result<Vec<u8>, String> {
    match timeout(WAIT, socket.recv()).await {
        Ok(Ok(b)) => Ok(b),
        Ok(Err(e)) => Err(format!("{e:?}")),
        Err(_) => Err("nothing in time".into()),
    }
}

async fn send(socket: &RaknetSocket, b: &[u8]) -> Result<(), String> {
    socket
        .send(b, Reliability::ReliableOrdered)
        .await
        .map_err(|e| format!("{e:?}"))
}

async fn player(
    socket: &RaknetSocket,
    peer: SocketAddr,
    registry: Arc<Registry>,
    domain: Arc<str>,
    verbose: bool,
) -> Result<(), String> {
    let first = recv(socket).await?;
    let protocol = request_network_settings(&first).ok_or("no RequestNetworkSettings first")?;
    send(socket, &network_settings(protocol)).await?;
    let second = recv(socket).await?;
    let address = login_address(&second, protocol)?;
    // (the address with its port, or without)
    let host = match address.rsplit_once(':') {
        Some((h, p)) if p.bytes().all(|b| b.is_ascii_digit()) => h,
        _ => address.as_str(),
    };
    let name = name_of(host, &domain);
    let lookup = name
        .as_deref()
        .map_or(Lookup::Unknown, |n| registry.lookup(n));
    if verbose {
        eprintln!(
            "[edge] bedrock {peer}: {address:?} (protocol {protocol}) -> {}",
            match &lookup {
                Lookup::Online(_) => "online",
                Lookup::Offline => "offline",
                Lookup::Unknown => "unknown",
            }
        );
    }
    let host = match lookup {
        Lookup::Online(host) => host,
        Lookup::Offline | Lookup::Unknown => {
            let text = if matches!(lookup, Lookup::Offline) {
                OFFLINE
            } else {
                UNKNOWN
            };
            send(socket, &disconnect(protocol, text)).await?;
            let _ = socket.flush().await;
            tokio::time::sleep(Duration::from_millis(500)).await;
            return Ok(());
        }
    };
    let name = name.unwrap_or_default();
    let Some((to_tab, mut from_tab)) = host.open(KIND_BEDROCK, &name, &peer.to_string()).await
    else {
        send(socket, &disconnect(protocol, OFFLINE)).await?;
        let _ = socket.flush().await;
        return Ok(());
    };
    let up = async {
        let mut first_two = frame(&first);
        first_two.extend_from_slice(&frame(&second));
        if !to_tab.send(&first_two).await {
            return;
        }
        loop {
            match socket.recv().await {
                Ok(b) => {
                    if !to_tab.send(&frame(&b)).await {
                        return;
                    }
                }
                Err(_) => return,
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
                if len > BATCH_MAX {
                    return;
                }
                if buf.len() < 4 + len {
                    break;
                }
                let b: Vec<u8> = buf.drain(..4 + len).skip(4).collect();
                if send(socket, &b).await.is_err() {
                    return;
                }
            }
            from_tab.written(data.len()).await;
        }
    };
    let tab_ended = tokio::select! {
        () = up => false,
        () = down => true,
    };
    // (the tab said its server does not take RakNet players: the client is told why)
    if tab_ended && from_tab.reason() == CLOSE_NOT_TAKEN {
        let _ = send(socket, &disconnect(protocol, NOT_TAKEN)).await;
        let _ = socket.flush().await;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    to_tab.close(CLOSE_END).await;
    Ok(())
}

/// What a RakNet player is told by a server of NetherNet only.
pub const NOT_TAKEN: &str =
    "This server takes Bedrock Edition 26.60 and later only. Update Minecraft and join again.";

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn request(protocol: i32) -> Vec<u8> {
        batch(REQUEST_NETWORK_SETTINGS, &protocol.to_be_bytes(), false)
    }

    /// A Login's batch as a client of `protocol` sends it, zlib-compressed and prefixed, typed `address`.
    fn login(protocol: i32, address: &str) -> Vec<u8> {
        let b64 = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s);
        let client = format!(
            "{}.{}.sig",
            b64(r#"{"alg":"ES384"}"#),
            b64(&format!(r#"{{"ServerAddress":"{address}","DeviceOS":7}}"#))
        );
        let identity = r#"{"AuthenticationType":0,"Certificate":"","Token":"t"}"#;
        let mut request = Vec::new();
        request.extend_from_slice(&(identity.len() as u32).to_le_bytes());
        request.extend_from_slice(identity.as_bytes());
        request.extend_from_slice(&(client.len() as u32).to_le_bytes());
        request.extend_from_slice(client.as_bytes());
        let mut body = protocol.to_be_bytes().to_vec();
        put_varuint(&mut body, request.len() as u32);
        body.extend_from_slice(&request);
        let plain = batch(LOGIN, &body, false);
        let mut z = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(&plain[1..]).unwrap();
        let mut out = vec![0xfe, 0x00];
        out.extend_from_slice(&z.finish().unwrap());
        out
    }

    #[test]
    fn the_settings_are_asked_for_and_answered() {
        assert_eq!(request_network_settings(&request(2225)), Some(2225));
        assert_eq!(
            request_network_settings(&batch(LOGIN, &[0; 4], false)),
            None
        );
        let answer = network_settings(2225);
        let list = packets(&answer[1..]).unwrap();
        assert_eq!(list[0].0, NETWORK_SETTINGS);
        assert_eq!(list[0].1.len(), 2 + 2 + 1 + 1 + 4);
        assert_eq!(
            packets(&network_settings(2259)[1..]).unwrap()[0].1.len(),
            11,
            "the recovery profile"
        );
    }

    #[test]
    fn the_typed_address_is_read_from_the_login() {
        let b = login(2225, "k3x9q2.shulker.munenick.me:19132");
        assert_eq!(
            login_address(&b, 2225).unwrap(),
            "k3x9q2.shulker.munenick.me:19132"
        );
        assert!(
            login_address(&[0xfe, 0x01, 1, 2], 2225).is_err(),
            "not the agreed algorithm"
        );
    }

    #[test]
    fn a_disconnect_is_laid_out_for_the_clients_protocol() {
        let d = disconnect(2225, "no");
        assert_eq!(&d[..2], &[0xfe, 0xff]);
        let list = packets(&d[2..]).unwrap();
        assert_eq!(list[0].0, DISCONNECT);
        // reason 0, message there, "no", "no"
        assert_eq!(list[0].1, &[0, 0, 2, b'n', b'o', 2, b'n', b'o']);
        let old = disconnect(600, "no");
        assert_eq!(&old[..1], &[0xfe], "no mark before 649");
        assert_eq!(packets(&old[1..]).unwrap()[0].1, &[0, 2, b'n', b'o']);
    }
}
