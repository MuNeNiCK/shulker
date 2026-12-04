//! Shulker's edge: Java Edition players on one TCP port, routed by the address they typed to the browser tab that
//! holds its name (`java`); the tabs' tunnels and the servers' restricted way out over WebSockets, behind a proxy that
//! handles TLS (`http`); the names (`registry`).

mod dns;
mod frame;
mod host;
mod http;
mod java;
mod registry;
mod wisp;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpListener;

const USAGE: &str = "shulker-edge [--http ADDRESS:PORT] [--java ADDRESS:PORT] [--domain DOMAIN] [--names FILE]
             [--allow-origin ORIGIN]... [--resolver ADDRESS:PORT] [--quiet]

  --http          the tunnels (/v1/host) and the servers' way out (/v1/wisp/), behind TLS  (127.0.0.1:8787)
  --java          Java Edition players                                                     (0.0.0.0:25565)
  --domain        the servers' addresses are <name>.DOMAIN                                 (shulker.munenick.me)
  --names         where the names are kept                                                 (names.json)
  --allow-origin  a page origin the WebSockets serve (repeatable; none: every page)
  --resolver      where the servers' allowed DNS questions go                              (1.1.1.1:53)";

#[tokio::main]
async fn main() -> ExitCode {
    let mut http_at: SocketAddr = "127.0.0.1:8787".parse().unwrap();
    let mut java_at: SocketAddr = "0.0.0.0:25565".parse().unwrap();
    let mut domain = "shulker.munenick.me".to_owned();
    let mut names = PathBuf::from("names.json");
    let mut origins: Vec<String> = Vec::new();
    let mut resolver: SocketAddr = "1.1.1.1:53".parse().unwrap();
    let mut verbose = true;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut value = || args.next().unwrap_or_default();
        let ok = match a.as_str() {
            "--http" => value().parse().map(|v| http_at = v).is_ok(),
            "--java" => value().parse().map(|v| java_at = v).is_ok(),
            "--domain" => {
                domain = value().trim_matches('.').to_ascii_lowercase();
                !domain.is_empty()
            }
            "--names" => {
                names = PathBuf::from(value());
                true
            }
            "--allow-origin" => {
                origins.push(value());
                true
            }
            "--resolver" => value().parse().map(|v| resolver = v).is_ok(),
            "--quiet" => {
                verbose = false;
                true
            }
            _ => false,
        };
        if !ok {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    }
    let registry = match registry::Registry::open(Some(names.clone())) {
        Ok(r) => Arc::new(r),
        Err(e) => {
            eprintln!("shulker-edge: the names: {e}");
            return ExitCode::FAILURE;
        }
    };
    let (http_listener, java_listener) = match (
        TcpListener::bind(http_at).await,
        TcpListener::bind(java_at).await,
    ) {
        (Ok(h), Ok(j)) => (h, j),
        (Err(e), _) | (_, Err(e)) => {
            eprintln!("shulker-edge: listening: {e}");
            return ExitCode::FAILURE;
        }
    };
    let domain: Arc<str> = domain.into();
    let state = Arc::new(http::State {
        registry: registry.clone(),
        domain: domain.clone(),
        policy: Arc::new(wisp::Policy::standard(resolver)),
        origins: (!origins.is_empty()).then_some(origins),
        verbose,
    });
    eprintln!(
        "shulker-edge: {domain}; Java on {}, the tunnels and Wisp on {}; names in {}",
        java_listener.local_addr().unwrap_or(java_at),
        http_listener.local_addr().unwrap_or(http_at),
        names.display()
    );
    // (names no tab claimed for 90 days are given back, looked at hourly)
    let keeper = registry.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            let gone = keeper.give_back_unused(registry::now());
            if gone > 0 {
                eprintln!("shulker-edge: {gone} unused name(s) given back");
            }
        }
    });
    let result = tokio::select! {
        r = http::serve(http_listener, state) => r,
        r = java::serve(java_listener, registry, domain, verbose) => r,
        _ = tokio::signal::ctrl_c() => Ok(()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("shulker-edge: {e}");
            ExitCode::FAILURE
        }
    }
}
