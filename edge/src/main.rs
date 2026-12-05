//! Shulker's edge: Java Edition players on one TCP port and Bedrock Edition players on one UDP port, routed by the
//! address they typed to the browser tab that holds its name (`java`, `bedrock`); the tabs' tunnels and the servers' restricted way out over WebSockets, behind a proxy that
//! handles TLS (`http`); the names (`registry`).

mod bedrock;
mod dns;
mod frame;
mod host;
mod http;
mod java;
mod limits;
mod registry;
mod tls;
mod wisp;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpListener;

const USAGE: &str = "shulker-edge [--http ADDRESS:PORT] [--java ADDRESS:PORT] [--bedrock ADDRESS:PORT] [--domain DOMAIN] [--names FILE]
             [--allow-origin ORIGIN]... [--resolver ADDRESS:PORT] [--quiet]
             [--https ADDRESS:PORT [--tls-dir DIR] [--acme URL]]
             [--limit-ip-per-minute N] [--limit-ip-at-once N] [--limit-tab-mib N] [--limit-wisp-mib N]
             [--limit-total-mib N]

  --http          the tunnels (/v1/host) and the servers' way out (/v1/wisp/), without TLS (127.0.0.1:8787); with
                  --https, the ACME challenges too (it must take port 80 of the edge's address)
  --https         the same over the edge's own TLS, for edge.DOMAIN: its certificate from Let's Encrypt (HTTP-01),
                  kept in --tls-dir (.) and renewed
  --acme          the ACME directory                       (https://acme-v02.api.letsencrypt.org/directory)
  --limit-*       new connections an address may open a minute (120) and hold at once (64), for each listener;
                  MiB a second a tab's players (16), a page's servers' way out (8), the edge in all (0: none)
  --java          Java Edition players                                                     (0.0.0.0:25565)
  --bedrock       Bedrock Edition players (UDP)                                            (0.0.0.0:19132)
  --bedrock-version, --bedrock-protocol   what Bedrock's server list shows               (1.26.66, 2225)
  --domain        the servers' addresses are <name>.DOMAIN                                 (shulker.munenick.me)
  --names         where the names are kept                                                 (names.json)
  --allow-origin  a page origin the WebSockets serve (repeatable; none: every page)
  --resolver      where the servers' allowed DNS questions go                              (1.1.1.1:53)";

#[tokio::main]
async fn main() -> ExitCode {
    let mut http_at: SocketAddr = "127.0.0.1:8787".parse().unwrap();
    let mut java_at: SocketAddr = "0.0.0.0:25565".parse().unwrap();
    let mut bedrock_at: SocketAddr = "0.0.0.0:19132".parse().unwrap();
    // (what Bedrock's server list shows for the edge: the version its servers are, as they come)
    let mut advert = bedrock::Advert {
        name: "Shulker".into(),
        protocol: 2225,
        version: "1.26.66".into(),
    };
    let mut domain = "shulker.munenick.me".to_owned();
    let mut names = PathBuf::from("names.json");
    let mut origins: Vec<String> = Vec::new();
    let mut resolver: SocketAddr = "1.1.1.1:53".parse().unwrap();
    let mut verbose = true;
    let mut https_at: Option<SocketAddr> = None;
    let mut tls_dir = PathBuf::from(".");
    let mut acme = "https://acme-v02.api.letsencrypt.org/directory".to_owned();
    let mut limits = limits::Config::default();
    const MIB: u64 = 1024 * 1024;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut value = || args.next().unwrap_or_default();
        let ok = match a.as_str() {
            "--http" => value().parse().map(|v| http_at = v).is_ok(),
            "--java" => value().parse().map(|v| java_at = v).is_ok(),
            "--bedrock" => value().parse().map(|v| bedrock_at = v).is_ok(),
            "--bedrock-version" => {
                advert.version = value();
                true
            }
            "--bedrock-protocol" => value().parse().map(|v| advert.protocol = v).is_ok(),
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
            "--https" => value().parse().map(|v| https_at = Some(v)).is_ok(),
            "--tls-dir" => {
                tls_dir = PathBuf::from(value());
                true
            }
            "--acme" => {
                acme = value();
                true
            }
            "--limit-ip-per-minute" => value()
                .parse()
                .map(|v| limits.per_ip_per_minute = v)
                .is_ok(),
            "--limit-ip-at-once" => value().parse().map(|v| limits.per_ip_at_once = v).is_ok(),
            "--limit-tab-mib" => value()
                .parse::<u64>()
                .map(|v| limits.tab_bytes = v * MIB)
                .is_ok(),
            "--limit-wisp-mib" => value()
                .parse::<u64>()
                .map(|v| limits.wisp_bytes = v * MIB)
                .is_ok(),
            "--limit-total-mib" => value()
                .parse::<u64>()
                .map(|v| limits.total_bytes = v * MIB)
                .is_ok(),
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
    // (the process's TLS: rustls with ring, for the edge's own certificate and its HTTPS clients. ring has no
    // post-quantum key exchange, which rustls now marks; it builds with no C toolchain beyond cc)
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let challenges: tls::Challenges = Default::default();
    let https = match https_at {
        Some(at) => {
            let current = tls::Acme {
                name: format!("edge.{domain}"),
                dir: tls_dir,
                directory: acme,
                challenges: challenges.clone(),
            }
            .start();
            match TcpListener::bind(at).await {
                Ok(l) => Some((l, tls::acceptor(current))),
                Err(e) => {
                    eprintln!("shulker-edge: listening: {e}");
                    return ExitCode::FAILURE;
                }
            }
        }
        None => None,
    };
    let domain: Arc<str> = domain.into();
    let limits = limits::Limits::new(limits);
    // (the addresses with nothing open and nothing opened in the last minute are forgotten)
    let sweeping = limits.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            sweeping.java.sweep();
            sweeping.http.sweep();
        }
    });
    let state = Arc::new(http::State {
        registry: registry.clone(),
        domain: domain.clone(),
        policy: Arc::new(wisp::Policy {
            verbose,
            ..wisp::Policy::standard(resolver)
        }),
        origins: (!origins.is_empty()).then_some(origins),
        challenges,
        limits: limits.clone(),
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
    let tls_side = {
        let state = state.clone();
        async move {
            match https {
                Some((listener, acceptor)) => http::serve(listener, Some(acceptor), state).await,
                None => std::future::pending().await,
            }
        }
    };
    let result = tokio::select! {
        r = http::serve(http_listener, None, state) => r,
        r = tls_side => r,
        r = java::serve(java_listener, registry.clone(), domain.clone(), limits.clone(), verbose) => r,
        r = bedrock::serve(bedrock_at, advert, registry, domain, limits, verbose) => r,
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
