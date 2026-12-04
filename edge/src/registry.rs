//! The names: each a label under the edge's domain, given at random, kept for the key that asked for it (a key of the
//! host's browser), and given back after 90 days in which no tab claimed it. Kept in a JSON file; which tab holds each
//! name now is in memory only.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::frame::{NAME_INVALID, NAME_OK, NAME_TAKEN};
use crate::host::Host;

/// A name no tab claimed for this long is given back.
pub const KEEP_SECONDS: u64 = 90 * 24 * 60 * 60;
/// The most names one key may hold.
pub const NAMES_PER_KEY: usize = 32;
/// The letters a new name is made of: no 0/o, 1/l/i, which are read for one another.
const LETTERS: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
const LENGTH: usize = 6;
/// Names for the edge's own use, and names that would mislead.
const RESERVED: &[&str] = &[
    "www",
    "edge",
    "api",
    "app",
    "admin",
    "mail",
    "ns",
    "ns1",
    "ns2",
    "status",
    "help",
    "support",
    "official",
    "mojang",
    "minecraft",
    "microsoft",
    "xbox",
    "shulker",
];

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    /// the key's 32 bytes, in hex
    key: String,
    created: u64,
    /// the last time a tab claimed it (seconds since 1970)
    used: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    names: HashMap<String, Entry>,
}

struct Inner {
    saved: Saved,
    online: HashMap<String, Arc<Host>>,
}

pub struct Registry {
    path: Option<PathBuf>,
    inner: Mutex<Inner>,
}

/// Where a name stands.
pub enum Lookup {
    Online(Arc<Host>),
    /// given, but no tab holds it now
    Offline,
    Unknown,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A label the edge could have given (its letters and length), and not one it keeps for itself.
pub fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !RESERVED.contains(&name)
}

impl Registry {
    /// The names kept in `path` (none: in memory only, for tests).
    pub fn open(path: Option<PathBuf>) -> std::io::Result<Registry> {
        let saved = match &path {
            Some(p) if p.exists() => serde_json::from_slice(&std::fs::read(p)?)
                .map_err(|e| std::io::Error::other(format!("{}: {e}", p.display())))?,
            _ => Saved::default(),
        };
        let r = Registry {
            path,
            inner: Mutex::new(Inner {
                saved,
                online: HashMap::new(),
            }),
        };
        r.give_back_unused(now());
        Ok(r)
    }

    fn save(&self, inner: &Inner) {
        let Some(path) = &self.path else { return };
        let tmp = path.with_extension("tmp");
        let ok = serde_json::to_vec_pretty(&inner.saved)
            .map_err(std::io::Error::other)
            .and_then(|b| std::fs::write(&tmp, b))
            .and_then(|()| std::fs::rename(&tmp, path));
        if let Err(e) = ok {
            eprintln!("[edge] names: not saved to {}: {e}", path.display());
        }
    }

    /// Give back the names no tab claimed for `KEEP_SECONDS` (none held now).
    pub fn give_back_unused(&self, now: u64) -> usize {
        let mut inner = self.inner.lock().unwrap();
        let Inner { saved, online } = &mut *inner;
        let before = saved.names.len();
        saved.names.retain(|name, e| {
            online.contains_key(name) || now.saturating_sub(e.used) < KEEP_SECONDS
        });
        let gone = before - saved.names.len();
        if gone > 0 {
            self.save(&inner);
        }
        gone
    }

    /// `host` (of key `key`) holds `name` from now on: `NAME_OK`, or why not. A name the key holds is taken from the
    /// tab that held it before (the same host, connected again).
    pub fn claim(&self, key: &[u8; 32], name: &str, host: &Arc<Host>) -> u8 {
        if !valid(name) {
            return NAME_INVALID;
        }
        let mut inner = self.inner.lock().unwrap();
        let key = hex(key);
        match inner.saved.names.get_mut(name) {
            None => return NAME_INVALID,
            Some(e) if e.key != key => return NAME_TAKEN,
            Some(e) => e.used = now(),
        }
        if let Some(before) = inner.online.insert(name.to_owned(), host.clone())
            && !Arc::ptr_eq(&before, host)
        {
            before.lost(name);
        }
        self.save(&inner);
        NAME_OK
    }

    /// A new name for key `key`, held by `host`; None: the key holds as many as it may.
    pub fn create(&self, key: &[u8; 32], host: &Arc<Host>) -> Option<String> {
        let mut inner = self.inner.lock().unwrap();
        let key = hex(key);
        if inner.saved.names.values().filter(|e| e.key == key).count() >= NAMES_PER_KEY {
            return None;
        }
        let name = loop {
            let n: String = (0..LENGTH)
                .map(|_| LETTERS[rand::random_range(0..LETTERS.len())] as char)
                .collect();
            if valid(&n) && !inner.saved.names.contains_key(&n) {
                break n;
            }
        };
        let t = now();
        inner.saved.names.insert(
            name.clone(),
            Entry {
                key,
                created: t,
                used: t,
            },
        );
        inner.online.insert(name.clone(), host.clone());
        self.save(&inner);
        Some(name)
    }

    /// `host` holds `name` no more (if it held it): the name is offline.
    pub fn let_go(&self, name: &str, host: &Arc<Host>) {
        let mut inner = self.inner.lock().unwrap();
        if inner.online.get(name).is_some_and(|h| Arc::ptr_eq(h, host)) {
            inner.online.remove(name);
        }
    }

    /// `host` is gone: the names it held are offline.
    pub fn release(&self, host: &Arc<Host>) {
        let mut inner = self.inner.lock().unwrap();
        inner.online.retain(|_, h| !Arc::ptr_eq(h, host));
    }

    pub fn lookup(&self, name: &str) -> Lookup {
        let inner = self.inner.lock().unwrap();
        if let Some(h) = inner.online.get(name) {
            return Lookup::Online(h.clone());
        }
        if inner.saved.names.contains_key(name) {
            Lookup::Offline
        } else {
            Lookup::Unknown
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_its_keys_and_comes_back_to_it() {
        let r = Registry::open(None).unwrap();
        let (a, b) = (Host::for_tests(), Host::for_tests());
        let name = r.create(&[1; 32], &a).unwrap();
        assert!(valid(&name) && name.len() == LENGTH);
        assert!(matches!(r.lookup(&name), Lookup::Online(h) if Arc::ptr_eq(&h, &a)));
        assert_eq!(r.claim(&[2; 32], &name, &b), NAME_TAKEN, "another key");
        assert_eq!(r.claim(&[1; 32], "nosuch", &b), NAME_INVALID);
        assert_eq!(r.claim(&[1; 32], "www", &b), NAME_INVALID);
        r.release(&a);
        assert!(matches!(r.lookup(&name), Lookup::Offline));
        assert_eq!(
            r.claim(&[1; 32], &name, &b),
            NAME_OK,
            "the same key, from another tab"
        );
        assert!(matches!(r.lookup(&name), Lookup::Online(h) if Arc::ptr_eq(&h, &b)));
        assert!(matches!(r.lookup("zzzzzz"), Lookup::Unknown));
        r.let_go(&name, &a);
        assert!(
            matches!(r.lookup(&name), Lookup::Online(h) if Arc::ptr_eq(&h, &b)),
            "not a's to let go"
        );
        r.let_go(&name, &b);
        assert!(matches!(r.lookup(&name), Lookup::Offline));
    }

    #[test]
    fn names_unused_for_90_days_are_given_back() {
        let r = Registry::open(None).unwrap();
        let h = Host::for_tests();
        let held = r.create(&[1; 32], &h).unwrap();
        let idle = r.create(&[1; 32], &h).unwrap();
        r.release(&h);
        assert_eq!(r.claim(&[1; 32], &held, &h), NAME_OK);
        let later = now() + KEEP_SECONDS + 1;
        assert_eq!(r.give_back_unused(later), 1, "only the one no tab holds");
        assert!(matches!(r.lookup(&idle), Lookup::Unknown));
        assert!(matches!(r.lookup(&held), Lookup::Online(_)));
    }

    #[test]
    fn a_key_holds_a_limited_number_of_names() {
        let r = Registry::open(None).unwrap();
        let h = Host::for_tests();
        for _ in 0..NAMES_PER_KEY {
            assert!(r.create(&[3; 32], &h).is_some());
        }
        assert!(r.create(&[3; 32], &h).is_none());
    }
}
