//! What the edge reads of the guests' DNS: Tidemark's gateway sends a guest's questions for outside names as UDP to a
//! public resolver, through the relay, so the edge sees each question. It forwards those for the allowed names and
//! answers the rest itself with "no such name"; the addresses the forwarded answers give are the ones the guest may
//! then connect to.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// A message's first question: its name (lower case, no final dot) and type.
pub fn question(m: &[u8]) -> Option<(String, u16)> {
    if m.len() < 12 || u16::from_be_bytes([m[4], m[5]]) == 0 {
        return None;
    }
    let mut at = 12;
    let mut labels = Vec::new();
    loop {
        let len = *m.get(at)? as usize;
        at += 1;
        if len == 0 {
            break;
        }
        // (a question's name is never compressed)
        if len & 0xc0 != 0 {
            return None;
        }
        labels.push(
            std::str::from_utf8(m.get(at..at + len)?)
                .ok()?
                .to_ascii_lowercase(),
        );
        at += len;
    }
    let kind = u16::from_be_bytes(m.get(at..at + 2)?.try_into().ok()?);
    Some((labels.join("."), kind))
}

/// The answer "no such name" to question `m`: its id and question, the recursion it asked for.
pub fn refuse(m: &[u8]) -> Option<Vec<u8>> {
    question(m)?;
    let end = skip_name(m, 12)? + 4;
    let mut out = Vec::with_capacity(end);
    out.extend_from_slice(&m[..2]);
    // QR, the question's opcode and RD; RA; NXDOMAIN
    out.push(0x80 | (m[2] & 0x79));
    out.push(0x80 | 3);
    out.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0]);
    out.extend_from_slice(m.get(12..end)?);
    Some(out)
}

fn skip_name(m: &[u8], mut at: usize) -> Option<usize> {
    loop {
        let len = *m.get(at)? as usize;
        if len == 0 {
            return Some(at + 1);
        }
        if len & 0xc0 == 0xc0 {
            return Some(at + 2);
        }
        at += 1 + len;
    }
}

/// The addresses (A and AAAA) among an answer's records.
pub fn addresses(m: &[u8]) -> Vec<IpAddr> {
    let mut out = Vec::new();
    let Some(head) = m.get(..12) else { return out };
    let (questions, answers) = (
        u16::from_be_bytes([head[4], head[5]]),
        u16::from_be_bytes([head[6], head[7]]),
    );
    let mut at = 12;
    for _ in 0..questions {
        match skip_name(m, at) {
            Some(a) => at = a + 4,
            None => return out,
        }
    }
    for _ in 0..answers {
        let Some(a) = skip_name(m, at) else {
            return out;
        };
        let Some(fixed) = m.get(a..a + 10) else {
            return out;
        };
        let kind = u16::from_be_bytes([fixed[0], fixed[1]]);
        let len = u16::from_be_bytes([fixed[8], fixed[9]]) as usize;
        let Some(data) = m.get(a + 10..a + 10 + len) else {
            return out;
        };
        match (kind, len) {
            (1, 4) => out.push(IpAddr::V4(Ipv4Addr::new(
                data[0], data[1], data[2], data[3],
            ))),
            (28, 16) => out.push(IpAddr::V6(Ipv6Addr::from(
                <[u8; 16]>::try_from(data).unwrap(),
            ))),
            _ => {}
        }
        at = a + 10 + len;
    }
    out
}

/// A name at `at` in message `m`, following compression pointers (lower case, no final dot).
fn read_name(m: &[u8], mut at: usize) -> Option<String> {
    let mut labels = Vec::new();
    for _ in 0..64 {
        let len = *m.get(at)? as usize;
        if len == 0 {
            return Some(labels.join("."));
        }
        if len & 0xc0 == 0xc0 {
            at = ((len & 0x3f) << 8) | *m.get(at + 1)? as usize;
            continue;
        }
        labels.push(
            std::str::from_utf8(m.get(at + 1..at + 1 + len)?)
                .ok()?
                .to_ascii_lowercase(),
        );
        at += 1 + len;
    }
    None
}

/// The names the answer's CNAME records point to.
pub fn cname_targets(m: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let Some(head) = m.get(..12) else { return out };
    let (questions, answers) = (
        u16::from_be_bytes([head[4], head[5]]),
        u16::from_be_bytes([head[6], head[7]]),
    );
    let mut at = 12;
    for _ in 0..questions {
        match skip_name(m, at) {
            Some(a) => at = a + 4,
            None => return out,
        }
    }
    for _ in 0..answers {
        let Some(a) = skip_name(m, at) else {
            return out;
        };
        let Some(fixed) = m.get(a..a + 10) else {
            return out;
        };
        let kind = u16::from_be_bytes([fixed[0], fixed[1]]);
        let len = u16::from_be_bytes([fixed[8], fixed[9]]) as usize;
        if kind == 5
            && let Some(name) = read_name(m, a + 10)
        {
            out.push(name);
        }
        at = a + 10 + len;
    }
    out
}

/// Whether `name` is one of `domains` or under one of them.
pub fn allowed(domains: &[String], name: &str) -> bool {
    let n = name.trim_end_matches('.').to_ascii_lowercase();
    domains.iter().any(|d| {
        n == *d
            || (n.len() > d.len()
                && n.ends_with(d.as_str())
                && n.as_bytes()[n.len() - d.len() - 1] == b'.')
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A question for `name` of type `kind`, id 0x1234, recursion desired.
    fn ask(name: &str, kind: u16) -> Vec<u8> {
        let mut m = vec![0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0];
        for label in name.split('.') {
            m.push(label.len() as u8);
            m.extend_from_slice(label.as_bytes());
        }
        m.push(0);
        m.extend_from_slice(&kind.to_be_bytes());
        m.extend_from_slice(&1u16.to_be_bytes());
        m
    }

    #[test]
    fn the_question_is_read() {
        assert_eq!(
            question(&ask("SessionServer.Mojang.com", 1)),
            Some(("sessionserver.mojang.com".into(), 1))
        );
        assert_eq!(question(&[0; 5]), None);
    }

    #[test]
    fn a_refusal_answers_the_question_it_was_asked() {
        let q = ask("example.org", 28);
        let r = refuse(&q).unwrap();
        assert_eq!(&r[..2], &[0x12, 0x34]);
        assert_eq!(r[2] & 0x80, 0x80, "an answer");
        assert_eq!(r[2] & 0x01, 0x01, "recursion desired, as asked");
        assert_eq!(r[3] & 0x0f, 3, "no such name");
        assert_eq!(question(&r), Some(("example.org".into(), 28)));
        assert_eq!(r.len(), q.len());
    }

    #[test]
    fn the_answers_addresses_are_read() {
        // the question, then a CNAME, an A and an AAAA, their names compressed
        let mut m = ask("piston-data.mojang.com", 1);
        m[6..8].copy_from_slice(&3u16.to_be_bytes());
        m[2] |= 0x80;
        let cname = [0xc0, 0x0c, 0, 5, 0, 1, 0, 0, 0, 60, 0, 2, 0xc0, 0x0c];
        m.extend_from_slice(&cname);
        m.extend_from_slice(&[0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 13, 107, 246, 57]);
        m.extend_from_slice(&[0xc0, 0x0c, 0, 28, 0, 1, 0, 0, 0, 60, 0, 16]);
        m.extend_from_slice(&[0x26, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        assert_eq!(
            cname_targets(&m),
            vec!["piston-data.mojang.com".to_owned()],
            "a pointer to the question's name"
        );
        assert_eq!(
            addresses(&m),
            vec![
                "13.107.246.57".parse::<IpAddr>().unwrap(),
                "2620::1".parse::<IpAddr>().unwrap()
            ]
        );
    }

    #[test]
    fn names_under_an_allowed_domain_are_allowed() {
        let list = vec!["mojang.com".to_owned(), "papermc.io".to_owned()];
        assert!(allowed(&list, "sessionserver.mojang.com"));
        assert!(allowed(&list, "mojang.com."));
        assert!(allowed(&list, "Fill-Data.PaperMC.io"));
        assert!(!allowed(&list, "evilmojang.com"));
        assert!(!allowed(&list, "mojang.com.example.org"));
    }
}
