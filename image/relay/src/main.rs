//! shulker-bedrock-relay [LISTEN] [SERVER]: in Shulker's guest, Bedrock Edition players' connections to the server.
//! The edge has a player's RakNet connection, has answered its network settings (compression) and read its Login; the
//! page carries its batches here over TCP (LISTEN, 0.0.0.0:19133), each its length (u32, little-endian) then its
//! bytes, from the client's first (RequestNetworkSettings). The relay opens its own RakNet connection to the server
//! (SERVER, 127.0.0.1:19132: Bedrock Dedicated Server, or Geyser), gives it the client's batches unchanged, drops the
//! server's NetworkSettings (the client has the edge's), and gives the server's batches back the same way.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use rust_raknet::{RaknetSocket, Reliability};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

const BATCH_MAX: usize = 8 * 1024 * 1024;
const NETWORK_SETTINGS: u32 = 143;
/// RakNet's protocol, as Bedrock speaks it.
const RAKNET: u8 = 11;

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let listen = args.next().unwrap_or_else(|| "0.0.0.0:19133".into());
    let server: SocketAddr = match args.next().unwrap_or_else(|| "127.0.0.1:19132".into()).parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("shulker-bedrock-relay: the server's address: {e}");
            std::process::exit(2);
        }
    };
    let listener = match TcpListener::bind(&listen).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("shulker-bedrock-relay: {listen}: {e}");
            std::process::exit(1);
        }
    };
    eprintln!("shulker-bedrock-relay: players on {listen}, to {server}");
    loop {
        let Ok((tcp, peer)) = listener.accept().await else { continue };
        tokio::spawn(async move {
            if let Err(e) = player(tcp, server).await {
                eprintln!("shulker-bedrock-relay: {peer}: {e}");
            }
        });
    }
}

async fn read_batch<R: AsyncRead + Unpin>(r: &mut R) -> Result<Option<Vec<u8>>, String> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.to_string()),
    }
    let len = u32::from_le_bytes(len) as usize;
    if len > BATCH_MAX {
        return Err(format!("a batch of {len} bytes"));
    }
    let mut b = vec![0u8; len];
    r.read_exact(&mut b).await.map_err(|e| e.to_string())?;
    Ok(Some(b))
}

async fn write_batch<W: AsyncWrite + Unpin>(w: &mut W, b: &[u8]) -> std::io::Result<()> {
    let mut out = Vec::with_capacity(4 + b.len());
    out.extend_from_slice(&(b.len() as u32).to_le_bytes());
    out.extend_from_slice(b);
    w.write_all(&out).await
}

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

/// Whether `b` is a batch of the server's NetworkSettings (sent before compression: no algorithm's mark, or "none").
fn is_network_settings(b: &[u8]) -> bool {
    let Some(rest) = b.strip_prefix(&[0xfe]) else { return false };
    let first_packet = |p: &[u8]| -> Option<u32> {
        let mut at = 0;
        varuint(p, &mut at)?;
        Some(varuint(p, &mut at)? & 0x3ff)
    };
    first_packet(rest) == Some(NETWORK_SETTINGS)
        || (rest.first() == Some(&0xff) && first_packet(&rest[1..]) == Some(NETWORK_SETTINGS))
}

async fn player(tcp: TcpStream, server: SocketAddr) -> Result<(), String> {
    let _ = tcp.set_nodelay(true);
    let (mut from_page, mut to_page) = tcp.into_split();
    let Some(first) = read_batch(&mut from_page).await? else { return Ok(()) };
    let socket = RaknetSocket::connect_with_version(&server, RAKNET)
        .await
        .map_err(|e| format!("the server: {e:?}"))?;
    let socket = Arc::new(socket);
    socket
        .send(&first, Reliability::ReliableOrdered)
        .await
        .map_err(|e| format!("{e:?}"))?;
    let reply = match timeout(Duration::from_secs(10), socket.recv()).await {
        Ok(Ok(b)) => b,
        Ok(Err(e)) => return Err(format!("the server: {e:?}")),
        Err(_) => return Err("the server did not answer the network settings".into()),
    };
    if !is_network_settings(&reply) {
        write_batch(&mut to_page, &reply).await.map_err(|e| e.to_string())?;
    }
    let up = {
        let socket = socket.clone();
        async move {
            while let Ok(Some(b)) = read_batch(&mut from_page).await {
                if socket.send(&b, Reliability::ReliableOrdered).await.is_err() {
                    return;
                }
            }
        }
    };
    let down = {
        let socket = socket.clone();
        async move {
            while let Ok(b) = socket.recv().await {
                if write_batch(&mut to_page, &b).await.is_err() {
                    return;
                }
            }
            let _ = to_page.shutdown().await;
        }
    };
    tokio::select! {
        () = up => {}
        () = down => {}
    }
    let _ = socket.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_servers_settings_are_known_with_or_without_the_mark() {
        // 0xFE, length 11, NetworkSettings (143 = 0x8f 0x01), 10 bytes
        let mut b = vec![0xfe, 12, 0x8f, 0x01];
        b.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert!(is_network_settings(&b));
        let mut marked = vec![0xfe, 0xff];
        marked.extend_from_slice(&b[1..]);
        assert!(is_network_settings(&marked));
        assert!(!is_network_settings(&[0xfe, 0x00, 0x01, 0x02]));
    }
}
