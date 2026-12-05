//! The tunnel between a host's tab and the edge: one WebSocket, one frame a binary message (docs/tunnel.md). The
//! edge says hello with a nonce; the tab claims its names with its key's signature of it (and asks for new ones); the
//! edge opens a stream in the tunnel for each player that comes to one of them. Each side sends at most `WINDOW`
//! bytes of a stream ahead of the other's credit. Integers are little-endian.

pub const HELLO: u8 = 0x01;
pub const CLAIM: u8 = 0x02;
pub const NAMES: u8 = 0x03;
pub const RELEASE: u8 = 0x04;
pub const OPEN: u8 = 0x10;
pub const DATA: u8 = 0x11;
pub const CREDIT: u8 = 0x12;
pub const CLOSE: u8 = 0x13;
pub const ERROR: u8 = 0x7f;

/// How many bytes of a stream either side may send before the other's first credit.
pub const WINDOW: u32 = 256 * 1024;
/// The most bytes of one DATA frame.
pub const PIECE: usize = 16 * 1024;
/// What the tab's key signs: this, then the hello's nonce.
pub const CLAIM_CONTEXT: &[u8] = b"shulker-claim:";

/// What a stream carries.
pub const KIND_JAVA: u8 = 1;
pub const KIND_BEDROCK: u8 = 2;
/// Bedrock's NetherNet signaling: an HTTP request's bytes to the guest's TCP 19132, its response's back
pub const KIND_SIGNAL: u8 = 3;
/// Bedrock's NetherNet media: the guest's UDP port (u16, big-endian), then datagrams, each its length then its bytes
pub const KIND_WEBRTC: u8 = 4;

/// A CLOSE's reason: the end.
pub const CLOSE_END: u8 = 0;
/// A CLOSE's reason, from the tab: its server does not take this kind of player (a RakNet player to a server of
/// NetherNet only).
pub const CLOSE_NOT_TAKEN: u8 = 2;

/// A claim's answer for one name.
pub const NAME_OK: u8 = 0;
/// the name has another key
pub const NAME_TAKEN: u8 = 1;
/// not a name the edge gives, or no new name could be given
pub const NAME_INVALID: u8 = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame<'a> {
    Hello {
        nonce: [u8; 32],
        domain: &'a str,
    },
    Claim {
        key: [u8; 32],
        signature: [u8; 64],
        names: Vec<&'a str>,
        new: u8,
    },
    /// the claimed names in order, then the new ones
    Names(Vec<(u8, &'a str)>),
    /// the tab holds these names no more (their servers stopped): players are answered "offline"
    Release(Vec<&'a str>),
    Open {
        stream: u32,
        kind: u8,
        name: &'a str,
        peer: &'a str,
    },
    Data {
        stream: u32,
        data: &'a [u8],
    },
    Credit {
        stream: u32,
        bytes: u32,
    },
    Close {
        stream: u32,
        reason: u8,
    },
    Error(&'a str),
}

fn short(out: &mut Vec<u8>, s: &str) {
    let b = &s.as_bytes()[..s.len().min(255)];
    out.push(b.len() as u8);
    out.extend_from_slice(b);
}

struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.b.get(self.at..self.at.checked_add(n)?)?;
        self.at += n;
        Some(s)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn short(&mut self) -> Option<&'a str> {
        let n = self.u8()? as usize;
        std::str::from_utf8(self.take(n)?).ok()
    }
    fn rest(&mut self) -> &'a [u8] {
        let s = &self.b[self.at.min(self.b.len())..];
        self.at = self.b.len();
        s
    }
}

impl<'a> Frame<'a> {
    pub fn encode(&self) -> Vec<u8> {
        let mut o = Vec::new();
        match self {
            Frame::Hello { nonce, domain } => {
                o.push(HELLO);
                o.extend_from_slice(nonce);
                o.extend_from_slice(domain.as_bytes());
            }
            Frame::Claim {
                key,
                signature,
                names,
                new,
            } => {
                o.push(CLAIM);
                o.extend_from_slice(key);
                o.extend_from_slice(signature);
                o.push(names.len().min(255) as u8);
                for n in names.iter().take(255) {
                    short(&mut o, n);
                }
                o.push(*new);
            }
            Frame::Names(list) => {
                o.push(NAMES);
                o.push(list.len().min(255) as u8);
                for (status, name) in list.iter().take(255) {
                    o.push(*status);
                    short(&mut o, name);
                }
            }
            Frame::Release(names) => {
                o.push(RELEASE);
                o.push(names.len().min(255) as u8);
                for n in names.iter().take(255) {
                    short(&mut o, n);
                }
            }
            Frame::Open {
                stream,
                kind,
                name,
                peer,
            } => {
                o.push(OPEN);
                o.extend_from_slice(&stream.to_le_bytes());
                o.push(*kind);
                short(&mut o, name);
                short(&mut o, peer);
            }
            Frame::Data { stream, data } => {
                o.push(DATA);
                o.extend_from_slice(&stream.to_le_bytes());
                o.extend_from_slice(data);
            }
            Frame::Credit { stream, bytes } => {
                o.push(CREDIT);
                o.extend_from_slice(&stream.to_le_bytes());
                o.extend_from_slice(&bytes.to_le_bytes());
            }
            Frame::Close { stream, reason } => {
                o.push(CLOSE);
                o.extend_from_slice(&stream.to_le_bytes());
                o.push(*reason);
            }
            Frame::Error(text) => {
                o.push(ERROR);
                o.extend_from_slice(text.as_bytes());
            }
        }
        o
    }

    pub fn decode(b: &'a [u8]) -> Option<Frame<'a>> {
        let mut r = Reader { b, at: 0 };
        let frame = match r.u8()? {
            HELLO => Frame::Hello {
                nonce: r.take(32)?.try_into().ok()?,
                domain: std::str::from_utf8(r.rest()).ok()?,
            },
            CLAIM => {
                let key = r.take(32)?.try_into().ok()?;
                let signature = r.take(64)?.try_into().ok()?;
                let n = r.u8()?;
                let names = (0..n).map(|_| r.short()).collect::<Option<Vec<_>>>()?;
                Frame::Claim {
                    key,
                    signature,
                    names,
                    new: r.u8()?,
                }
            }
            NAMES => {
                let n = r.u8()?;
                Frame::Names(
                    (0..n)
                        .map(|_| Some((r.u8()?, r.short()?)))
                        .collect::<Option<Vec<_>>>()?,
                )
            }
            RELEASE => {
                let n = r.u8()?;
                Frame::Release((0..n).map(|_| r.short()).collect::<Option<Vec<_>>>()?)
            }
            OPEN => Frame::Open {
                stream: r.u32()?,
                kind: r.u8()?,
                name: r.short()?,
                peer: r.short()?,
            },
            DATA => Frame::Data {
                stream: r.u32()?,
                data: r.rest(),
            },
            CREDIT => Frame::Credit {
                stream: r.u32()?,
                bytes: r.u32()?,
            },
            CLOSE => Frame::Close {
                stream: r.u32()?,
                reason: r.u8()?,
            },
            ERROR => Frame::Error(std::str::from_utf8(r.rest()).ok()?),
            _ => return None,
        };
        // (nothing may follow a frame that has an end of its own)
        (r.at == b.len()).then_some(frame)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_come_back_as_they_went() {
        let frames = [
            Frame::Hello {
                nonce: [7; 32],
                domain: "shulker.munenick.me",
            },
            Frame::Claim {
                key: [1; 32],
                signature: [2; 64],
                names: vec!["k3x9q2", "abcdef"],
                new: 1,
            },
            Frame::Names(vec![(NAME_OK, "k3x9q2"), (NAME_TAKEN, "abcdef")]),
            Frame::Release(vec!["k3x9q2"]),
            Frame::Open {
                stream: 9,
                kind: KIND_JAVA,
                name: "k3x9q2",
                peer: "203.0.113.5:51234",
            },
            Frame::Data {
                stream: 9,
                data: b"hello",
            },
            Frame::Credit {
                stream: 9,
                bytes: 65536,
            },
            Frame::Close {
                stream: 9,
                reason: 0,
            },
            Frame::Error("no"),
        ];
        for f in frames {
            assert_eq!(Frame::decode(&f.encode()), Some(f.clone()), "{f:?}");
        }
    }

    #[test]
    fn a_frame_with_too_little_or_too_much_is_refused() {
        assert_eq!(Frame::decode(&[CREDIT, 1, 0, 0, 0, 1]), None);
        assert_eq!(Frame::decode(&[CLOSE, 1, 0, 0, 0, 0, 9]), None);
        assert_eq!(Frame::decode(&[0x55]), None);
    }
}
