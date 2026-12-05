//! The edge's own certificates, from Let's Encrypt, kept in the data directory, renewed 30 days before they end and put
//! in place without a restart. Until there is one, its TLS port refuses handshakes, and it is asked for again every 5
//! minutes. Two:
//! - for its WebSockets, its own name (`edge.<domain>`), by HTTP-01: the edge answers on its plain HTTP port, which
//!   takes port 80 at its address (the servers' wildcard record names the edge too);
//! - for Bedrock's signaling, the servers' names (`*.<domain>`), by DNS-01, which a wildcard needs: the zone's DNS
//!   hands `_acme-challenge.<domain>` to the edge (an NS record), and the edge answers it itself (`acme_dns`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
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
/// How often the edge looks at its certificate (and asks again, when it has none).
const LOOK: Duration = Duration::from_secs(300);

/// The HTTP-01 challenges being answered: token -> key authorization.
pub type Challenges = Arc<Mutex<HashMap<String, String>>>;
/// The DNS-01 challenges being answered: the TXT records of `_acme-challenge.<domain>`.
pub type DnsChallenges = Arc<Mutex<Vec<String>>>;

/// How the edge proves it holds the name.
#[derive(Clone)]
pub enum Proof {
    Http(Challenges),
    Dns(DnsChallenges),
}

pub struct Acme {
    /// the name the certificate is for (`*.` and a domain, for a wildcard)
    pub name: String,
    /// where the certificate, its key and the ACME account are kept
    pub dir: PathBuf,
    /// the ACME directory (Let's Encrypt's)
    pub directory: String,
    /// how the name is proved: what the plain HTTP side answers at /.well-known/acme-challenge/<token>, or what the
    /// edge's DNS answers for `_acme-challenge`
    pub proof: Proof,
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
        // (a wildcard's files are named "_." and the domain)
        let file = self.name.replace('*', "_");
        (
            self.dir.join(format!("{file}.crt")),
            self.dir.join(format!("{file}.key")),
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

    /// The certificate in use from now on: the one kept, or none until one is obtained; a task obtains and renews it.
    pub fn start(self) -> Arc<Current> {
        if let Err(e) = std::fs::create_dir_all(&self.dir) {
            eprintln!("shulker-edge: TLS: {}: {e}", self.dir.display());
        }
        let current = Arc::new(Current(RwLock::new(None)));
        if let Some((c, until)) = self.kept() {
            *current.0.write().unwrap() = Some(Arc::new(c));
            eprintln!("shulker-edge: TLS for {} until {until}", self.name);
        }
        let held = current.clone();
        tokio::spawn(async move {
            loop {
                let left = self
                    .kept()
                    .map_or(0, |(_, u)| u.saturating_sub(crate::registry::now()));
                if left <= RENEW_BEFORE {
                    match self.obtain().await {
                        Ok((c, until)) => {
                            *held.0.write().unwrap() = Some(Arc::new(c));
                            eprintln!(
                                "shulker-edge: TLS for {}: a certificate until {until}",
                                self.name
                            );
                        }
                        Err(e) => eprintln!(
                            "shulker-edge: TLS for {}: no certificate yet: {e}",
                            self.name
                        ),
                    }
                }
                tokio::time::sleep(LOOK).await;
            }
        });
        current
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
        let mut tokens = Vec::new();
        let mut records = Vec::new();
        let mut authorizations = order.authorizations();
        while let Some(result) = authorizations.next().await {
            let mut authz = result.map_err(|e| format!("the authorization: {e}"))?;
            if authz.status == AuthorizationStatus::Valid {
                continue;
            }
            match &self.proof {
                Proof::Http(challenges) => {
                    let mut challenge = authz
                        .challenge(ChallengeType::Http01)
                        .ok_or("no HTTP-01 challenge offered")?;
                    let answer = challenge.key_authorization().as_str().to_owned();
                    challenges
                        .lock()
                        .unwrap()
                        .insert(challenge.token.clone(), answer);
                    tokens.push(challenge.token.clone());
                    challenge
                        .set_ready()
                        .await
                        .map_err(|e| format!("the challenge: {e}"))?;
                }
                Proof::Dns(txt) => {
                    let mut challenge = authz
                        .challenge(ChallengeType::Dns01)
                        .ok_or("no DNS-01 challenge offered")?;
                    let value = challenge.key_authorization().dns_value();
                    txt.lock().unwrap().push(value.clone());
                    records.push(value);
                    challenge
                        .set_ready()
                        .await
                        .map_err(|e| format!("the challenge: {e}"))?;
                }
            }
        }
        let ready = order.poll_ready(&RetryPolicy::default()).await;
        match &self.proof {
            Proof::Http(challenges) => {
                let mut answers = challenges.lock().unwrap();
                for t in &tokens {
                    answers.remove(t);
                }
            }
            Proof::Dns(txt) => txt.lock().unwrap().retain(|v| !records.contains(v)),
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

/// The TLS acceptor that serves the certificate in use.
pub fn acceptor(current: Arc<Current>) -> tokio_rustls::TlsAcceptor {
    let config = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_cert_resolver(current);
    tokio_rustls::TlsAcceptor::from(Arc::new(config))
}
