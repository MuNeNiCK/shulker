//! The edge's DNS, for one name only: `_acme-challenge.<domain>`, which the zone hands to the edge (an NS record), so
//! that Let's Encrypt's DNS-01 challenge for the servers' wildcard certificate is answered here and no key to the
//! zone's DNS is kept on the edge. It answers that name's TXT records (the challenges being proved), its SOA and NS,
//! and refuses every other name.

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;

use tokio::net::UdpSocket;

use crate::tls::DnsChallenges;

const TXT: u16 = 16;
const SOA: u16 = 6;
const NS: u16 = 2;
const ANY: u16 = 255;
/// How long the answers may be kept: briefly, as the challenges change.
const TTL: u32 = 30;

/// A name in wire format: its labels, each its length then its bytes, then 0.
fn wire(name: &str) -> Vec<u8> {
    let mut out = Vec::new();
    for label in name.trim_end_matches('.').split('.') {
        out.push(label.len() as u8);
        out.extend_from_slice(label.as_bytes());
    }
    out.push(0);
    out
}

fn record(out: &mut Vec<u8>, kind: u16, data: &[u8]) {
    // the name: a pointer to the question's (at 12)
    out.extend_from_slice(&[0xc0, 0x0c]);
    out.extend_from_slice(&kind.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&TTL.to_be_bytes());
    out.extend_from_slice(&(data.len() as u16).to_be_bytes());
    out.extend_from_slice(data);
}

/// The answer to query `q` for zone `zone` (served by `ns`), with the TXT records `txt`; None: not a query to answer.
pub fn answer(q: &[u8], zone: &str, ns: &str, txt: &[String]) -> Option<Vec<u8>> {
    if q.len() < 12 || q[2] & 0x80 != 0 {
        return None;
    }
    let (name, kind) = crate::dns::question(q)?;
    let end = {
        let mut at = 12;
        loop {
            let len = *q.get(at)? as usize;
            at += 1;
            if len == 0 {
                break;
            }
            at += len;
        }
        at + 4
    };
    let mut out = Vec::with_capacity(512);
    out.extend_from_slice(&q[..2]);
    let ours = name == zone.trim_end_matches('.').to_ascii_lowercase();
    // QR, AA, the opcode and RD as asked; REFUSED for a name not ours
    out.push(0x84 | (q[2] & 0x79));
    out.push(if ours { 0 } else { 5 });
    out.extend_from_slice(&1u16.to_be_bytes());
    let mut answers: Vec<(u16, Vec<u8>)> = Vec::new();
    if ours {
        if kind == TXT || kind == ANY {
            for v in txt {
                let b = v.as_bytes();
                let mut data = vec![b.len().min(255) as u8];
                data.extend_from_slice(&b[..b.len().min(255)]);
                answers.push((TXT, data));
            }
        }
        if kind == SOA || kind == ANY {
            answers.push((SOA, soa(ns)));
        }
        if kind == NS || kind == ANY {
            answers.push((NS, wire(ns)));
        }
    }
    out.extend_from_slice(&(answers.len() as u16).to_be_bytes());
    // (no data: the SOA in the authority section, so the "none" is kept no longer than it says)
    let authority = ours && answers.is_empty();
    out.extend_from_slice(&(authority as u16).to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(q.get(12..end)?);
    for (k, data) in &answers {
        record(&mut out, *k, data);
    }
    if authority {
        record(&mut out, SOA, &soa(ns));
    }
    Some(out)
}

fn soa(ns: &str) -> Vec<u8> {
    let mut data = wire(ns);
    data.extend_from_slice(&wire(&format!("hostmaster.{ns}")));
    // serial (the time: it changes as the challenges do), refresh, retry, expire, minimum
    let serial = crate::registry::now() as u32;
    for v in [serial, 300, 60, 3600, TTL] {
        data.extend_from_slice(&v.to_be_bytes());
    }
    data
}

/// Answer DNS on `at` (UDP) for `zone`, served by `ns`, with the challenges `txt`.
pub async fn serve(
    at: SocketAddr,
    zone: String,
    ns: String,
    txt: DnsChallenges,
    verbose: bool,
) -> io::Result<()> {
    let socket = Arc::new(UdpSocket::bind(at).await?);
    let mut buf = vec![0u8; 1500];
    loop {
        let (n, from) = socket.recv_from(&mut buf).await?;
        let values = txt.lock().unwrap().clone();
        if let Some(a) = answer(&buf[..n], &zone, &ns, &values) {
            if verbose && let Some((name, kind)) = crate::dns::question(&buf[..n]) {
                eprintln!(
                    "[edge] dns {from}: {name} {kind} -> {} answer(s)",
                    u16::from_be_bytes([a[6], a[7]])
                );
            }
            let _ = socket.send_to(&a, from).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(name: &str, kind: u16) -> Vec<u8> {
        let mut m = vec![0xab, 0xcd, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0];
        m.extend_from_slice(&wire(name));
        m.extend_from_slice(&kind.to_be_bytes());
        m.extend_from_slice(&1u16.to_be_bytes());
        m
    }

    const ZONE: &str = "_acme-challenge.shulker.munenick.me";
    const NS_NAME: &str = "edge.shulker.munenick.me";

    #[test]
    fn the_challenges_are_answered_as_txt_records() {
        let txt = vec!["abc".to_owned(), "defg".to_owned()];
        let a = answer(
            &ask("_ACME-challenge.shulker.munenick.me", TXT),
            ZONE,
            NS_NAME,
            &txt,
        )
        .unwrap();
        assert_eq!(&a[..2], &[0xab, 0xcd]);
        assert_eq!(a[2] & 0x84, 0x84, "an authoritative answer");
        assert_eq!(a[3] & 0x0f, 0, "no error");
        assert_eq!(u16::from_be_bytes([a[6], a[7]]), 2, "two TXT records");
        let s = String::from_utf8_lossy(&a);
        assert!(s.contains("abc") && s.contains("defg"));
    }

    #[test]
    fn no_challenge_is_no_data_with_the_soa() {
        let a = answer(&ask(ZONE, TXT), ZONE, NS_NAME, &[]).unwrap();
        assert_eq!(a[3] & 0x0f, 0);
        assert_eq!(u16::from_be_bytes([a[6], a[7]]), 0);
        assert_eq!(u16::from_be_bytes([a[8], a[9]]), 1, "the SOA as authority");
    }

    #[test]
    fn other_names_are_refused() {
        let a = answer(&ask("example.org", TXT), ZONE, NS_NAME, &["x".into()]).unwrap();
        assert_eq!(a[3] & 0x0f, 5);
        assert_eq!(u16::from_be_bytes([a[6], a[7]]), 0);
        assert!(
            answer(&a, ZONE, NS_NAME, &[]).is_none(),
            "an answer is not answered"
        );
    }
}
