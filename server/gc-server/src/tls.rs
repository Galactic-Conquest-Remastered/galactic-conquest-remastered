//! The self-signed ECDSA P-256 certificate players pin by fingerprint, reused across restarts.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use anyhow::Context;
use rcgen::{CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose};
use rustls::pki_types::pem::PemObject as _;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tracing::info;

use crate::ids::{hex, sha256};
use crate::store::{write_atomic, write_json};

/// How long a new certificate is valid.
const VALID_DAYS: i64 = 825;
/// A certificate this close to expiry is replaced.
const RENEW_WITHIN_DAYS: i64 = 30;

/// `tls/meta.json`, shared with the Node server's layout.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Meta {
    fingerprint: String,
    not_after: String,
    sans: Vec<String>,
}

/// The serving certificate and its pin.
#[derive(Debug, Clone)]
pub struct Certificate {
    /// SHA-256 of the DER certificate, lowercase hex: what join codes pin.
    pub fingerprint: String,
    /// rustls settings for the listener.
    pub server_config: Arc<rustls::ServerConfig>,
}

/// Loads `<dataDir>/tls` or issues a new certificate when it is missing, expiring, or names differ.
///
/// # Errors
/// Fails when the certificate cannot be issued, written, or loaded.
pub fn open(data_dir: &Path, bind_host: &str, public_address: &str) -> anyhow::Result<Certificate> {
    let dir = data_dir.join("tls");
    let sans = required_sans(bind_host, public_address);
    let (cert_pem, key_pem) = match stored(&dir, &sans) {
        Some(pems) => pems,
        None => issue(&dir, &sans)?,
    };
    let cert = CertificateDer::from_pem_slice(cert_pem.as_bytes()).context("tls/cert.pem is invalid")?;
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes()).context("tls/key.pem is invalid")?;
    let fingerprint = hex(&sha256(&cert));
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let server_config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .context("The TLS certificate and key do not match")?;
    Ok(Certificate { fingerprint, server_config: Arc::new(server_config) })
}

/// Names the certificate must cover: loopback, a specific bind address, and the public host.
fn required_sans(bind_host: &str, public_address: &str) -> Vec<String> {
    let mut sans = vec!["localhost".to_owned(), "127.0.0.1".to_owned(), "::1".to_owned()];
    let mut add = |value: &str| {
        let value = value.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
        if !value.is_empty() && value != "0.0.0.0" && value != "::" && !sans.contains(&value) {
            sans.push(value);
        }
    };
    add(bind_host);
    add(&host_of(public_address));
    sans.sort();
    sans
}

/// The host part of `[scheme://]host[:port][/path]`.
fn host_of(address: &str) -> String {
    let rest = address.trim();
    let rest = rest.split_once("://").map_or(rest, |(_, rest)| rest);
    let authority = rest.split('/').next().unwrap_or_default();
    if let Some(bracketed) = authority.strip_prefix('[') {
        return bracketed.split(']').next().unwrap_or_default().to_owned();
    }
    match authority.matches(':').count() {
        1 => authority.split(':').next().unwrap_or_default().to_owned(),
        _ => authority.to_owned(),
    }
}

/// The stored PEMs when they agree with their meta file, cover `sans`, and are not near expiry.
fn stored(dir: &Path, sans: &[String]) -> Option<(String, String)> {
    let cert_pem = fs::read_to_string(dir.join("cert.pem")).ok()?;
    let key_pem = fs::read_to_string(dir.join("key.pem")).ok()?;
    let meta: Meta = serde_json::from_str(&fs::read_to_string(dir.join("meta.json")).ok()?).ok()?;
    let der = CertificateDer::from_pem_slice(cert_pem.as_bytes()).ok()?;
    let not_after = OffsetDateTime::parse(&meta.not_after, &Rfc3339).ok()?;
    let fresh = not_after - OffsetDateTime::now_utc() > time::Duration::days(RENEW_WITHIN_DAYS);
    let matches = hex(&sha256(&der)) == meta.fingerprint && meta.sans == sans && key_pem.contains("PRIVATE KEY");
    (fresh && matches).then_some((cert_pem, key_pem))
}

/// Issues and writes a new certificate; returns its PEMs.
fn issue(dir: &Path, sans: &[String]) -> anyhow::Result<(String, String)> {
    let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)?;
    let mut params = CertificateParams::new(sans.to_vec())?;
    let now = OffsetDateTime::now_utc();
    params.not_before = now - time::Duration::minutes(5);
    params.not_after = now + time::Duration::days(VALID_DAYS);
    params.distinguished_name = DistinguishedName::new();
    params.distinguished_name.push(DnType::CommonName, "galactic-conquest");
    params.is_ca = IsCa::ExplicitNoCa;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let not_after = params.not_after.format(&Rfc3339)?;
    let cert = params.self_signed(&key)?;
    let (cert_pem, key_pem) = (cert.pem(), key.serialize_pem());
    let fingerprint = hex(&sha256(cert.der()));
    write_atomic(&dir.join("key.pem"), key_pem.as_bytes())?;
    write_atomic(&dir.join("cert.pem"), cert_pem.as_bytes())?;
    write_json(&dir.join("meta.json"), &Meta { fingerprint: fingerprint.clone(), not_after, sans: sans.to_vec() })?;
    info!(fingerprint = %fingerprint, "tls.certificate.issued");
    Ok((cert_pem, key_pem))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_certificate_is_reused_until_its_names_change() {
        let dir = tempfile::tempdir().unwrap();
        let first = open(dir.path(), "0.0.0.0", "203.0.113.5:8000").unwrap();
        let again = open(dir.path(), "0.0.0.0", "203.0.113.5:8000").unwrap();
        let moved = open(dir.path(), "0.0.0.0", "example.org:8000").unwrap();
        assert_eq!(first.fingerprint, again.fingerprint);
        assert_ne!(first.fingerprint, moved.fingerprint);
        assert_eq!(first.fingerprint.len(), 64);
    }

    #[test]
    fn public_hosts_are_read_from_any_address_form() {
        assert_eq!(host_of("https://Example.org:9/x"), "Example.org");
        assert_eq!(host_of("[::2]:80"), "::2");
        assert_eq!(host_of("10.0.0.1"), "10.0.0.1");
    }
}
