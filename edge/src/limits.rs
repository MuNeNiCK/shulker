//! The edge's safety limits (design 7): how fast one address may open connections and how many it may hold, and how
//! many bytes a second a tab's players, a server's way out, and the edge as a whole may move. Set by the command line;
//! the defaults keep out floods without getting in the way of play.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct Config {
    /// new connections one address may open a minute (each listener counts its own)
    pub per_ip_per_minute: u32,
    /// connections one address may hold at once (each listener counts its own)
    pub per_ip_at_once: u32,
    /// bytes a second a tab's players may move, both ways together (0: no limit)
    pub tab_bytes: u64,
    /// bytes a second a server's way out may move, both ways together (0: no limit)
    pub wisp_bytes: u64,
    /// bytes a second the edge may move in all (0: no limit)
    pub total_bytes: u64,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            per_ip_per_minute: 120,
            per_ip_at_once: 64,
            tab_bytes: 16 * 1024 * 1024,
            wisp_bytes: 8 * 1024 * 1024,
            total_bytes: 0,
        }
    }
}

/// A rate in bytes a second, as a bucket: what is taken beyond it is waited for.
#[derive(Debug)]
pub struct Pace {
    rate: f64,
    burst: f64,
    state: Mutex<(f64, Instant)>,
}

impl Pace {
    /// `rate` bytes a second (0: no limit), a second's worth at once.
    pub fn new(rate: u64) -> Pace {
        Pace {
            rate: rate as f64,
            burst: rate as f64,
            state: Mutex::new((rate as f64, Instant::now())),
        }
    }

    /// How long to wait before `n` more bytes may move (they are counted now).
    pub fn debit(&self, n: usize) -> Duration {
        if self.rate == 0.0 {
            return Duration::ZERO;
        }
        let mut s = self.state.lock().unwrap();
        let now = Instant::now();
        let (tokens, at) = *s;
        let tokens =
            (tokens + now.duration_since(at).as_secs_f64() * self.rate).min(self.burst) - n as f64;
        *s = (tokens, now);
        if tokens >= 0.0 {
            Duration::ZERO
        } else {
            Duration::from_secs_f64(-tokens / self.rate)
        }
    }
}

/// Moving `n` bytes through each of `paces`, waiting for the slowest.
pub async fn take_all(paces: &[&Pace], n: usize) {
    let wait = paces
        .iter()
        .map(|p| p.debit(n))
        .max()
        .unwrap_or(Duration::ZERO);
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
}

/// The limits in force: the configuration, each listener's addresses, the edge's total.
pub struct Limits {
    pub config: Config,
    pub java: Arc<Doors>,
    pub http: Arc<Doors>,
    pub bedrock: Arc<Doors>,
    pub signaling: Arc<Doors>,
    pub media: Arc<Doors>,
    pub total: Pace,
}

impl Limits {
    pub fn new(config: Config) -> Arc<Limits> {
        Arc::new(Limits {
            java: Doors::new(&config),
            http: Doors::new(&config),
            bedrock: Doors::new(&config),
            signaling: Doors::new(&config),
            media: Doors::new(&config),
            total: Pace::new(config.total_bytes),
            config,
        })
    }
}

#[derive(Default)]
struct Seen {
    /// when its connections of the last minute were opened
    opened: Vec<Instant>,
    open: u32,
}

/// The connections of each address, for one listener.
pub struct Doors {
    per_minute: u32,
    at_once: u32,
    seen: Mutex<HashMap<IpAddr, Seen>>,
}

/// An admitted connection: counted as open until dropped.
pub struct Admitted {
    doors: Arc<Doors>,
    ip: IpAddr,
}

impl Drop for Admitted {
    fn drop(&mut self) {
        let mut seen = self.doors.seen.lock().unwrap();
        if let Some(s) = seen.get_mut(&self.ip) {
            s.open = s.open.saturating_sub(1);
            if s.open == 0 && s.opened.is_empty() {
                seen.remove(&self.ip);
            }
        }
    }
}

impl Doors {
    pub fn new(config: &Config) -> Arc<Doors> {
        Arc::new(Doors {
            per_minute: config.per_ip_per_minute,
            at_once: config.per_ip_at_once,
            seen: Mutex::new(HashMap::new()),
        })
    }

    /// A new connection from `ip`, if it is within its limits.
    pub fn admit(self: &Arc<Self>, ip: IpAddr) -> Option<Admitted> {
        let now = Instant::now();
        let mut seen = self.seen.lock().unwrap();
        let s = seen.entry(ip).or_default();
        s.opened
            .retain(|t| now.duration_since(*t) < Duration::from_secs(60));
        if (self.per_minute > 0 && s.opened.len() as u32 >= self.per_minute)
            || (self.at_once > 0 && s.open >= self.at_once)
        {
            return None;
        }
        s.opened.push(now);
        s.open += 1;
        Some(Admitted {
            doors: self.clone(),
            ip,
        })
    }

    /// Forget the addresses with nothing open and nothing opened in the last minute.
    pub fn sweep(&self) {
        let now = Instant::now();
        self.seen.lock().unwrap().retain(|_, s| {
            s.opened
                .retain(|t| now.duration_since(*t) < Duration::from_secs(60));
            s.open > 0 || !s.opened.is_empty()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_held_to_its_rate_and_its_count() {
        let doors = Doors::new(&Config {
            per_ip_per_minute: 3,
            per_ip_at_once: 2,
            ..Config::default()
        });
        let ip: IpAddr = "203.0.113.5".parse().unwrap();
        let a = doors.admit(ip).unwrap();
        let _b = doors.admit(ip).unwrap();
        assert!(doors.admit(ip).is_none(), "two at once");
        drop(a);
        let _c = doors.admit(ip).unwrap();
        drop(_c);
        assert!(doors.admit(ip).is_none(), "three a minute");
        assert!(
            doors.admit("203.0.113.6".parse().unwrap()).is_some(),
            "another address"
        );
    }

    #[test]
    fn a_pace_lets_a_second_through_then_waits() {
        let p = Pace::new(1000);
        assert!(p.debit(1000).is_zero());
        let wait = p.debit(500);
        assert!(
            wait >= Duration::from_millis(450) && wait <= Duration::from_millis(510),
            "{wait:?}"
        );
        assert!(Pace::new(0).debit(1 << 30).is_zero(), "no limit");
    }
}
