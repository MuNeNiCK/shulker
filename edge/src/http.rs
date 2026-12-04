//! The edge's HTTP side, over its own TLS (`tls`) or behind a proxy that handles it: the tabs' tunnels (`/v1/host`),
//! the servers' way out (`/v1/wisp/`), and `/healthz`. A WebSocket from a page of another site is refused (a request without an Origin is
//! not a browser's, and is served: the origin is no defence by itself).

use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpListener;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http;

use crate::limits::Limits;
use crate::registry::Registry;
use crate::wisp::Policy;
use crate::{host, wisp};

const WAIT: Duration = Duration::from_secs(10);
const HEAD_MAX: usize = 16 * 1024;

pub struct State {
    pub registry: Arc<Registry>,
    pub domain: Arc<str>,
    pub policy: Arc<Policy>,
    /// the page origins served (none: every page)
    pub origins: Option<Vec<String>>,
    pub limits: Arc<Limits>,
    /// the ACME HTTP-01 challenges the edge answers (its own certificate's)
    pub challenges: crate::tls::Challenges,
    pub verbose: bool,
}

/// A stream whose first bytes were read already: they are read again first.
struct Replay<S> {
    head: Vec<u8>,
    at: usize,
    inner: S,
}

impl<S: AsyncRead + Unpin> AsyncRead for Replay<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.at < self.head.len() {
            let n = buf.remaining().min(self.head.len() - self.at);
            let at = self.at;
            buf.put_slice(&self.head[at..at + n]);
            self.at += n;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Replay<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Serve `listener`'s connections, over TLS if `tls` is given.
pub async fn serve(
    listener: TcpListener,
    tls: Option<tokio_rustls::TlsAcceptor>,
    state: Arc<State>,
) -> io::Result<()> {
    loop {
        let (tcp, peer) = listener.accept().await?;
        let Some(admitted) = state.limits.http.admit(peer.ip()) else {
            continue;
        };
        let (state, tls) = (state.clone(), tls.clone());
        tokio::spawn(async move {
            let _admitted = admitted;
            let _ = tcp.set_nodelay(true);
            let r = match tls {
                Some(acceptor) => match timeout(WAIT, acceptor.accept(tcp)).await {
                    Ok(Ok(stream)) => request(stream, peer, state.clone()).await,
                    Ok(Err(e)) => Err(io::Error::other(format!("TLS: {e}"))),
                    Err(_) => Err(io::Error::other("TLS: no handshake in time")),
                },
                None => request(tcp, peer, state.clone()).await,
            };
            if let Err(e) = r
                && state.verbose
            {
                eprintln!("[edge] http {peer}: {e}");
            }
        });
    }
}

/// The request's head (up to its blank line) and what was read with it.
async fn head<S: AsyncRead + Unpin>(tcp: &mut S) -> io::Result<(Vec<u8>, usize)> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        let n = tcp.read(&mut chunk).await?;
        if n == 0 {
            return Err(io::Error::other("closed before its request"));
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            return Ok((buf, end + 4));
        }
        if buf.len() > HEAD_MAX {
            return Err(io::Error::other("a request head too large"));
        }
    }
}

async fn plain<S: AsyncWrite + Unpin>(tcp: &mut S, status: &str, body: &str) -> io::Result<()> {
    let text = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    tcp.write_all(text.as_bytes()).await?;
    tcp.shutdown().await
}

async fn request<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    mut tcp: S,
    peer: SocketAddr,
    state: Arc<State>,
) -> io::Result<()> {
    let (buf, end) = timeout(WAIT, head(&mut tcp))
        .await
        .map_err(|_| io::Error::other("no request in time"))??;
    let text = String::from_utf8_lossy(&buf[..end]).into_owned();
    let mut lines = text.split("\r\n");
    let path = lines
        .next()
        .and_then(|l| l.split(' ').nth(1))
        .unwrap_or("")
        .to_owned();
    let header = |name: &str| {
        text.split("\r\n").skip(1).find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case(name)
                .then(|| v.trim().to_owned())
        })
    };
    let upgrade = header("upgrade").is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    if !upgrade {
        if let Some(token) = path.strip_prefix("/.well-known/acme-challenge/") {
            let answer = state.challenges.lock().unwrap().get(token).cloned();
            return match answer {
                Some(a) => plain(&mut tcp, "200 OK", &a).await,
                None => plain(&mut tcp, "404 Not Found", "not here").await,
            };
        }
        return match path.as_str() {
            "/healthz" => plain(&mut tcp, "200 OK", "ok").await,
            _ => plain(&mut tcp, "404 Not Found", "not here").await,
        };
    }
    if let (Some(origins), Some(origin)) = (&state.origins, header("origin"))
        && !origins.contains(&origin)
    {
        return plain(
            &mut tcp,
            "403 Forbidden",
            "this edge does not serve that site's pages",
        )
        .await;
    }
    // (who is behind the proxy, for the logs)
    let who = header("x-forwarded-for")
        .and_then(|v| v.split(',').next().map(|s| s.trim().to_owned()))
        .unwrap_or_else(|| peer.to_string());
    let io = Replay {
        head: buf,
        at: 0,
        inner: tcp,
    };
    if path == "/v1/host" {
        let ws = tokio_tungstenite::accept_async(io)
            .await
            .map_err(|e| io::Error::other(format!("WebSocket: {e}")))?;
        host::connection(
            ws,
            state.registry.clone(),
            state.domain.clone(),
            who,
            state.limits.clone(),
            state.verbose,
        )
        .await;
        return Ok(());
    }
    if path == "/v1/wisp" || path.starts_with("/v1/wisp/") {
        // (v2 when a subprotocol is asked for: the answer must name it, or a browser drops the connection)
        let v2 = Arc::new(AtomicBool::new(false));
        let asked = v2.clone();
        let callback =
            move |request: &Request, mut response: Response| -> Result<Response, ErrorResponse> {
                if let Some(first) = request
                    .headers()
                    .get(http::header::SEC_WEBSOCKET_PROTOCOL)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.split(',').next())
                    && let Ok(value) = first.trim().parse()
                {
                    response
                        .headers_mut()
                        .insert(http::header::SEC_WEBSOCKET_PROTOCOL, value);
                    asked.store(true, Ordering::SeqCst);
                }
                Ok(response)
            };
        let ws = tokio_tungstenite::accept_hdr_async(io, callback)
            .await
            .map_err(|e| io::Error::other(format!("WebSocket: {e}")))?;
        let r = wisp::connection(
            ws,
            state.policy.clone(),
            v2.load(Ordering::SeqCst),
            state.limits.clone(),
        )
        .await;
        if state.verbose {
            eprintln!(
                "[edge] wisp {who}: {}",
                r.err().unwrap_or_else(|| "closed".into())
            );
        }
        return Ok(());
    }
    let mut tcp = io.inner;
    plain(&mut tcp, "404 Not Found", "not here").await
}
