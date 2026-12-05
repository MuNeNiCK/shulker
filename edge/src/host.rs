//! A host's tab, connected through the tunnel: the names it holds, and a stream in the tunnel for each player who came
//! to one of them. What a player sends goes to the tab as it has credit for it; what the tab sends goes to the player,
//! and the tab is given credit again once it is written.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Semaphore, mpsc};
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

use crate::frame::{CLAIM_CONTEXT, Frame, NAME_INVALID, NAME_OK, NAME_TAKEN, PIECE, WINDOW};
use crate::limits::{Limits, Pace, take_all};
use crate::registry::Registry;

/// How long a tab may take to claim its names after the edge's hello.
const CLAIM_WAIT: Duration = Duration::from_secs(10);
/// The most players one tab takes at a time.
const STREAMS: usize = 1024;
/// The most new names one claim may ask for.
const NEW_PER_CLAIM: u8 = 8;

struct StreamEnd {
    /// what the tab sends, to the player's task; None: the tab ended the stream
    to_player: mpsc::UnboundedSender<Option<Vec<u8>>>,
    /// why the tab ended it
    reason: Arc<std::sync::atomic::AtomicU8>,
    /// the bytes the edge may still send the tab on this stream
    credit: Arc<Semaphore>,
}

pub struct Host {
    out: mpsc::Sender<Vec<u8>>,
    streams: Mutex<HashMap<u32, StreamEnd>>,
    next: AtomicU32,
    /// the bytes a second this tab's players may move
    pace: Pace,
    limits: Arc<Limits>,
}

/// The edge's side of a stream, towards the tab.
pub struct ToTab {
    host: Arc<Host>,
    id: u32,
    credit: Arc<Semaphore>,
}

/// What the tab sends on a stream.
pub struct FromTab {
    host: Arc<Host>,
    id: u32,
    from_tab: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    reason: Arc<std::sync::atomic::AtomicU8>,
}

impl Host {
    fn new(out: mpsc::Sender<Vec<u8>>, limits: Arc<Limits>) -> Arc<Host> {
        Arc::new(Host {
            out,
            streams: Mutex::new(HashMap::new()),
            next: AtomicU32::new(1),
            pace: Pace::new(limits.config.tab_bytes),
            limits,
        })
    }

    #[cfg(test)]
    pub fn for_tests() -> Arc<Host> {
        Host::new(mpsc::channel(1).0, Limits::new(Default::default()))
    }

    /// Wait as the limits ask before `n` more bytes move.
    async fn paced(&self, n: usize) {
        take_all(&[&self.pace, &self.limits.total], n).await;
    }

    /// Another tab of the same key took `name`: this tab is told it holds it no more.
    pub fn lost(&self, name: &str) {
        let _ = self
            .out
            .try_send(Frame::Names(vec![(NAME_TAKEN, name)]).encode());
    }

    /// A stream for a player of `kind` who came to `name` from `peer`; None: the tab has as many as it takes, or is
    /// gone.
    pub async fn open(
        self: &Arc<Self>,
        kind: u8,
        name: &str,
        peer: &str,
    ) -> Option<(ToTab, FromTab)> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let credit = Arc::new(Semaphore::new(WINDOW as usize));
        let (to_player, from_tab) = mpsc::unbounded_channel();
        let reason = Arc::new(std::sync::atomic::AtomicU8::new(0));
        {
            let mut streams = self.streams.lock().unwrap();
            if streams.len() >= STREAMS {
                return None;
            }
            streams.insert(
                id,
                StreamEnd {
                    to_player,
                    reason: reason.clone(),
                    credit: credit.clone(),
                },
            );
        }
        let open = Frame::Open {
            stream: id,
            kind,
            name,
            peer,
        };
        if self.out.send(open.encode()).await.is_err() {
            self.streams.lock().unwrap().remove(&id);
            return None;
        }
        Some((
            ToTab {
                host: self.clone(),
                id,
                credit,
            },
            FromTab {
                host: self.clone(),
                id,
                from_tab,
                reason,
            },
        ))
    }

    fn data(&self, stream: u32, data: Vec<u8>) {
        if let Some(s) = self.streams.lock().unwrap().get(&stream) {
            let _ = s.to_player.send(Some(data));
        }
    }

    fn credit(&self, stream: u32, bytes: u32) {
        if let Some(s) = self.streams.lock().unwrap().get(&stream) {
            s.credit.add_permits(
                (bytes as usize).min(Semaphore::MAX_PERMITS - s.credit.available_permits()),
            );
        }
    }

    /// The tab ended the stream, saying why.
    fn closed(&self, stream: u32, reason: u8) {
        if let Some(s) = self.streams.lock().unwrap().get(&stream) {
            s.reason.store(reason, Ordering::Relaxed);
        }
        self.end(stream);
    }

    /// The stream ended (by the tab, or the player's side): its tasks are told.
    fn end(&self, stream: u32) {
        if let Some(s) = self.streams.lock().unwrap().remove(&stream) {
            let _ = s.to_player.send(None);
            s.credit.close();
        }
    }

    fn end_all(&self) {
        let ids: Vec<u32> = self.streams.lock().unwrap().keys().copied().collect();
        for id in ids {
            self.end(id);
        }
    }
}

impl ToTab {
    /// Send `data` to the tab, as its credit allows: false once the stream or the tab is gone.
    pub async fn send(&self, data: &[u8]) -> bool {
        for piece in data.chunks(PIECE) {
            match self.credit.acquire_many(piece.len() as u32).await {
                Ok(p) => p.forget(),
                Err(_) => return false,
            }
            self.host.paced(piece.len()).await;
            let frame = Frame::Data {
                stream: self.id,
                data: piece,
            };
            if self.host.out.send(frame.encode()).await.is_err() {
                return false;
            }
        }
        true
    }

    /// The player's side ended: the tab is told.
    pub async fn close(&self, reason: u8) {
        if self.host.streams.lock().unwrap().contains_key(&self.id) {
            let _ = self
                .host
                .out
                .send(
                    Frame::Close {
                        stream: self.id,
                        reason,
                    }
                    .encode(),
                )
                .await;
            self.host.end(self.id);
        }
    }
}

impl FromTab {
    /// What the tab sent next; None: the stream ended.
    pub async fn recv(&mut self) -> Option<Vec<u8>> {
        self.from_tab.recv().await.flatten()
    }

    /// Why the tab ended the stream (once `recv` said it ended): a CLOSE's reason.
    pub fn reason(&self) -> u8 {
        self.reason.load(Ordering::Relaxed)
    }

    /// `n` bytes the tab sent were written to the player: the tab may send as many again.
    pub async fn written(&self, n: usize) {
        // (the tab sends more once it is given credit: the limits hold that back)
        self.host.paced(n).await;
        let _ = self
            .host
            .out
            .send(
                Frame::Credit {
                    stream: self.id,
                    bytes: n as u32,
                }
                .encode(),
            )
            .await;
    }
}

fn verify(key: &[u8; 32], signature: &[u8; 64], nonce: &[u8; 32]) -> bool {
    let Ok(k) = ed25519_dalek::VerifyingKey::from_bytes(key) else {
        return false;
    };
    let mut message = CLAIM_CONTEXT.to_vec();
    message.extend_from_slice(nonce);
    k.verify_strict(&message, &ed25519_dalek::Signature::from_bytes(signature))
        .is_ok()
}

/// A tab's tunnel, until it closes.
pub async fn connection<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    ws: WebSocketStream<S>,
    registry: Arc<Registry>,
    domain: Arc<str>,
    peer: String,
    limits: Arc<Limits>,
    verbose: bool,
) {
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
    let host = Host::new(out.clone(), limits);
    let nonce: [u8; 32] = rand::random();
    let _ = out
        .send(
            Frame::Hello {
                nonce,
                domain: &domain,
            }
            .encode(),
        )
        .await;
    let fail = |text: &str| Frame::Error(text).encode();
    let mut key: Option<[u8; 32]> = None;
    loop {
        let message = match key {
            None => match timeout(CLAIM_WAIT, source.next()).await {
                Ok(m) => m,
                Err(_) => {
                    let _ = out.send(fail("no claim in time")).await;
                    break;
                }
            },
            Some(_) => source.next().await,
        };
        let data = match message {
            Some(Ok(Message::Binary(b))) => b,
            Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
            Some(Ok(_)) => continue,
        };
        match Frame::decode(&data) {
            Some(Frame::Claim {
                key: k,
                signature,
                names,
                new,
            }) => {
                if key.is_some_and(|known| known != k) {
                    let _ = out.send(fail("one key a tunnel")).await;
                    break;
                }
                if key.is_none() {
                    if !verify(&k, &signature, &nonce) {
                        let _ = out.send(fail("the signature is wrong")).await;
                        break;
                    }
                    key = Some(k);
                }
                let mut answer: Vec<(u8, String)> = names
                    .iter()
                    .map(|n| (registry.claim(&k, n, &host), (*n).to_owned()))
                    .collect();
                for _ in 0..new.min(NEW_PER_CLAIM) {
                    answer.push(match registry.create(&k, &host) {
                        Some(n) => (NAME_OK, n),
                        None => (NAME_INVALID, String::new()),
                    });
                }
                if verbose {
                    eprintln!("[edge] host {peer}: {answer:?}");
                }
                let list: Vec<(u8, &str)> = answer.iter().map(|(s, n)| (*s, n.as_str())).collect();
                if out.send(Frame::Names(list).encode()).await.is_err() {
                    break;
                }
            }
            Some(Frame::Release(names)) if key.is_some() => {
                for n in names {
                    registry.let_go(n, &host);
                }
            }
            Some(Frame::Data { stream, data }) if key.is_some() => host.data(stream, data.to_vec()),
            Some(Frame::Credit { stream, bytes }) if key.is_some() => host.credit(stream, bytes),
            Some(Frame::Close { stream, reason }) if key.is_some() => host.closed(stream, reason),
            _ => {
                let _ = out.send(fail("a frame out of place")).await;
                break;
            }
        }
    }
    registry.release(&host);
    host.end_all();
    drop(out);
    drop(host);
    // (what was sent last, the error's text, goes out; the players' tasks let go of the tab once they end)
    let stop = writer.abort_handle();
    if timeout(Duration::from_secs(2), writer).await.is_err() {
        stop.abort();
    }
    if verbose {
        eprintln!("[edge] host {peer}: gone");
    }
}
