//! The edge's own TLS for its WebSockets: one certificate for its name (`edge.<domain>`), from Let's Encrypt by the
//! DNS-01 challenge (the TXT record made and removed through Cloudflare's API), kept in the data directory, renewed 30
//! days before it ends and put in place without a restart.

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use instant_acme::{
    Account, AccountCredentials, AuthorizationStatus, ChallengeType, Identifier, NewAccount,
    NewOrder, OrderStatus, RetryPolicy,
};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};

/// Renew when the certificate has less than this left.
const RENEW_BEFORE: u64 = 30 * 24 * 60 * 60;

pub struct Acme {
    /// the name the certificate is for
    pub name: String,
    /// where the certificate, its key and the ACME account are kept
    pub dir: PathBuf,
    /// the ACME directory (Let's Encrypt's)
    pub directory: String,
    /// a Cloudflare API token that may edit the DNS of the zone the name is in
    pub cloudflare_token: String,
}

/// The certificate in use, swapped when renewed.
#[derive(Debug)]
pub struct Current(RwLock<Option<Arc<CertifiedKey>>>);

impl ResolvesServerCert for Current {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.0.read().unwrap().clone()
    }
}

fn certified(chain_pem: &str, key_pem: &str) -> Result<(CertifiedKey, u64), String> {
    let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(chain_pem.as_bytes())
        .collect::<Result<_, _>>()
        .map_err(|e| format!("the certificate: {e}"))?;
    let first = chain.first().ok_or("no certificate")?;
    let (_, parsed) =
        x509_parser::parse_x509_certificate(first).map_err(|e| format!("the certificate: {e}"))?;
    let not_after = parsed.validity().not_after.timestamp().max(0) as u64;
    let key =
        PrivateKeyDer::from_pem_slice(key_pem.as_bytes()).map_err(|e| format!("the key: {e}"))?;
    let signing = rustls::crypto::ring::sign::any_supported_type(&key)
        .map_err(|e| format!("the key: {e}"))?;
    Ok((CertifiedKey::new(chain, signing), not_after))
}

impl Acme {
    fn files(&self) -> (PathBuf, PathBuf, PathBuf) {
        (
            self.dir.join(format!("{}.crt", self.name)),
            self.dir.join(format!("{}.key", self.name)),
            self.dir.join("acme-account.json"),
        )
    }

    /// The certificate kept, if there is one: it and when it ends.
    fn kept(&self) -> Option<(CertifiedKey, u64)> {
        let (crt, key, _) = self.files();
        certified(
            &std::fs::read_to_string(crt).ok()?,
            &std::fs::read_to_string(key).ok()?,
        )
        .ok()
    }

    /// The certificate in use from now on (kept, or obtained now), and a task that renews it.
    pub async fn start(self) -> Result<Arc<Current>, String> {
        let current = Arc::new(Current(RwLock::new(None)));
        let until = match self.kept() {
            Some((c, until)) if until > crate::registry::now() + RENEW_BEFORE => {
                *current.0.write().unwrap() = Some(Arc::new(c));
                until
            }
            _ => {
                let (c, until) = self.obtain().await?;
                *current.0.write().unwrap() = Some(Arc::new(c));
                until
            }
        };
        eprintln!("shulker-edge: TLS for {} until {}", self.name, until);
        let held = current.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(12 * 3600)).await;
                let left = self
                    .kept()
                    .map_or(0, |(_, u)| u.saturating_sub(crate::registry::now()));
                if left > RENEW_BEFORE {
                    continue;
                }
                match self.obtain().await {
                    Ok((c, until)) => {
                        *held.0.write().unwrap() = Some(Arc::new(c));
                        eprintln!("shulker-edge: TLS for {} renewed, until {until}", self.name);
                    }
                    Err(e) => eprintln!("shulker-edge: TLS for {}: not renewed: {e}", self.name),
                }
            }
        });
        Ok(current)
    }

    async fn account(&self) -> Result<Account, String> {
        let (_, _, path) = self.files();
        let builder = Account::builder().map_err(|e| e.to_string())?;
        if let Ok(saved) = std::fs::read(&path)
            && let Ok(credentials) = serde_json::from_slice::<AccountCredentials>(&saved)
        {
            return builder
                .from_credentials(credentials)
                .await
                .map_err(|e| e.to_string());
        }
        let (account, credentials) = builder
            .create(
                &NewAccount {
                    contact: &[],
                    terms_of_service_agreed: true,
                    only_return_existing: false,
                },
                self.directory.clone(),
                None,
            )
            .await
            .map_err(|e| format!("the ACME account: {e}"))?;
        let _ = std::fs::write(&path, serde_json::to_vec(&credentials).unwrap_or_default());
        Ok(account)
    }

    /// A new certificate, kept in the data directory.
    async fn obtain(&self) -> Result<(CertifiedKey, u64), String> {
        let account = self.account().await?;
        let mut order = account
            .new_order(&NewOrder::new(&[Identifier::Dns(self.name.clone())]))
            .await
            .map_err(|e| format!("the order: {e}"))?;
        let cloudflare = Cloudflare::new(&self.cloudflare_token, &self.name).await?;
        let mut records = Vec::new();
        let mut authorizations = order.authorizations();
        while let Some(result) = authorizations.next().await {
            let mut authz = result.map_err(|e| format!("the authorization: {e}"))?;
            if authz.status == AuthorizationStatus::Valid {
                continue;
            }
            let mut challenge = authz
                .challenge(ChallengeType::Dns01)
                .ok_or("no DNS-01 challenge offered")?;
            let value = challenge.key_authorization().dns_value();
            let record = format!("_acme-challenge.{}", self.name);
            records.push(cloudflare.add_txt(&record, &value).await?);
            cloudflare.wait_visible(&record, &value).await;
            challenge
                .set_ready()
                .await
                .map_err(|e| format!("the challenge: {e}"))?;
        }
        let ready = order.poll_ready(&RetryPolicy::default()).await;
        for id in &records {
            cloudflare.remove(id).await;
        }
        match ready {
            Ok(OrderStatus::Ready) => {}
            Ok(other) => return Err(format!("the order is {other:?}")),
            Err(e) => return Err(format!("the order: {e}")),
        }
        let key_pem = order
            .finalize()
            .await
            .map_err(|e| format!("finalizing: {e}"))?;
        let chain_pem = order
            .poll_certificate(&RetryPolicy::default())
            .await
            .map_err(|e| format!("the certificate: {e}"))?;
        let (crt, key, _) = self.files();
        std::fs::write(&key, &key_pem).map_err(|e| format!("{}: {e}", key.display()))?;
        std::fs::write(&crt, &chain_pem).map_err(|e| format!("{}: {e}", crt.display()))?;
        certified(&chain_pem, &key_pem)
    }
}

/// The DNS of the Cloudflare zone a name is in.
struct Cloudflare {
    http: reqwest::Client,
    token: String,
    zone: String,
}

const API: &str = "https://api.cloudflare.com/client/v4";

impl Cloudflare {
    /// The zone `name` is in: the longest of its parent domains the token sees.
    async fn new(token: &str, name: &str) -> Result<Cloudflare, String> {
        let http = reqwest::Client::new();
        let labels: Vec<&str> = name.split('.').collect();
        for start in 0..labels.len().saturating_sub(1) {
            let candidate = labels[start..].join(".");
            let r: serde_json::Value = http
                .get(format!("{API}/zones"))
                .query(&[("name", candidate.as_str())])
                .bearer_auth(token)
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|e| format!("Cloudflare: {e}"))?
                .json()
                .await
                .map_err(|e| format!("Cloudflare: {e}"))?;
            if let Some(id) = r["result"][0]["id"].as_str() {
                return Ok(Cloudflare {
                    http,
                    token: token.to_owned(),
                    zone: id.to_owned(),
                });
            }
        }
        Err(format!("Cloudflare: no zone of {name} is this token's"))
    }

    async fn add_txt(&self, name: &str, value: &str) -> Result<String, String> {
        let r: serde_json::Value = self
            .http
            .post(format!("{API}/zones/{}/dns_records", self.zone))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "type": "TXT", "name": name, "content": value, "ttl": 60 }))
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("Cloudflare: the TXT record: {e}"))?
            .json()
            .await
            .map_err(|e| format!("Cloudflare: {e}"))?;
        r["result"]["id"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| format!("Cloudflare: the TXT record: {r}"))
    }

    async fn remove(&self, id: &str) {
        let _ = self
            .http
            .delete(format!("{API}/zones/{}/dns_records/{id}", self.zone))
            .bearer_auth(&self.token)
            .send()
            .await;
    }

    /// Wait (2 minutes at most) until a public resolver answers the record with the value.
    async fn wait_visible(&self, name: &str, value: &str) {
        for _ in 0..24 {
            let seen = async {
                let r: serde_json::Value = self
                    .http
                    .get("https://cloudflare-dns.com/dns-query")
                    .query(&[("name", name), ("type", "TXT")])
                    .header("accept", "application/dns-json")
                    .send()
                    .await
                    .ok()?
                    .json()
                    .await
                    .ok()?;
                Some(
                    r["Answer"]
                        .as_array()?
                        .iter()
                        .any(|a| a["data"].as_str().is_some_and(|d| d.contains(value))),
                )
            };
            if seen.await == Some(true) {
                return;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
}

/// The TLS acceptor that serves the certificate in use.
pub fn acceptor(current: Arc<Current>) -> tokio_rustls::TlsAcceptor {
    let config = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_cert_resolver(current);
    tokio_rustls::TlsAcceptor::from(Arc::new(config))
}
