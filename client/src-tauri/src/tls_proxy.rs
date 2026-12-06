// Loopback HTTP/WS forwarder that dials a master over a pinned TLS certificate, by TCP or over EOS.
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error, SignatureScheme};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

/// How long one address may take to accept a connection. Long enough for a slow mobile link, short
/// enough that an IPv6 address a router firewall drops falls back to the next address before players give up.
const CONNECT_WITHIN: Duration = Duration::from_secs(4);

/// How long the master may take to answer the TLS handshake. An EOS stream that never reaches the host
/// otherwise waits forever; this is longer than the join check's own wait, so it only ends dead tunnels.
const HANDSHAKE_WITHIN: Duration = Duration::from_secs(20);

/// One address a master listens on.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Endpoint {
    host: String,
    port: u16,
}

impl Endpoint {
    /// An endpoint at `host` (a name, an IPv4 address, or an IPv6 address with or without brackets) and `port`.
    pub fn new(host: &str, port: u16) -> Self {
        Self { host: host.trim().to_owned(), port }
    }

    /// The host without IPv6 brackets, as sockets and TLS names take it.
    fn host(&self) -> &str {
        self.host.trim_start_matches('[').trim_end_matches(']')
    }
}

/// Where a proxy's connections go before TLS runs over them.
#[derive(Clone, Debug)]
enum Target {
    /// A master reachable at any of several addresses; `preferred` is the one that last answered.
    Tcp { endpoints: Arc<[Endpoint]>, preferred: Arc<AtomicUsize> },
    /// A master behind the host with this EOS id.
    Eos { peer: String },
}

impl Target {
    /// Names the route for the app log without any address: `direct`, or `eos <first id characters>`.
    fn label(&self) -> String {
        match self {
            Target::Tcp { .. } => "direct".to_string(),
            Target::Eos { peer } => format!("eos {}", peer.get(..8).unwrap_or(peer)),
        }
    }
}

/// SHA-256 pin of a server certificate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CertPin([u8; 32]);

impl CertPin {
    /// Parses 64 hex characters into a pin.
    pub fn parse(hex: &str) -> Result<Self, String> {
        let trimmed = hex.trim();
        if trimmed.len() != 64 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("Invalid certificate fingerprint".to_string());
        }
        let mut bytes = [0u8; 32];
        for (index, chunk) in trimmed.as_bytes().chunks(2).enumerate() {
            let text = std::str::from_utf8(chunk).map_err(|_| "Invalid certificate fingerprint".to_string())?;
            bytes[index] = u8::from_str_radix(text, 16)
                .map_err(|_| "Invalid certificate fingerprint".to_string())?;
        }
        Ok(Self(bytes))
    }

    /// True when the DER certificate hashes to this pin.
    pub fn matches(&self, der: &[u8]) -> bool {
        Sha256::digest(der).as_slice() == self.0
    }
}

/// Checks the leaf certificate against one fingerprint and ignores the CA store.
#[derive(Debug)]
struct FingerprintVerifier {
    pin: CertPin,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for FingerprintVerifier {
    /// Accepts the leaf only when its SHA-256 matches the pin.
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        if self.pin.matches(end_entity.as_ref()) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(Error::General("certificate fingerprint mismatch".into()))
        }
    }

    /// Verifies a TLS 1.2 handshake signature with the process crypto provider.
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    /// Verifies a TLS 1.3 handshake signature with the process crypto provider.
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    /// Signature schemes this pin verifier can check.
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

struct ProxySlot {
    origin: String,
    stop: watch::Sender<bool>,
}

static PROXIES: Mutex<Option<HashMap<String, ProxySlot>>> = Mutex::new(None);

/// Loopback address to dial for a configured bind host.
pub fn dial_host(bind_host: &str) -> &str {
    match bind_host {
        "0.0.0.0" | "::" | "" => "127.0.0.1",
        other => other,
    }
}

/// Plain HTTP origin for a loopback master that is not using TLS.
pub fn plain_http_origin(bind_host: &str, port: u16) -> String {
    let host = dial_host(bind_host);
    if host.contains(':') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    }
}

/// Starts or reuses a loopback proxy to `host:port` and returns its HTTP origin.
pub async fn open(host: &str, port: u16, fingerprint: &str) -> Result<String, String> {
    open_any(vec![Endpoint::new(host, port)], fingerprint).await
}

/// Starts or reuses a loopback proxy that dials the first of `endpoints` that answers; returns its HTTP origin.
pub async fn open_any(endpoints: Vec<Endpoint>, fingerprint: &str) -> Result<String, String> {
    if endpoints.is_empty() {
        return Err("The join code has no address".into());
    }
    open_target(Target::Tcp { endpoints: endpoints.into(), preferred: Arc::new(AtomicUsize::new(0)) }, fingerprint).await
}

/// Starts or reuses a loopback proxy to the master behind EOS host `peer` and returns its HTTP origin.
///
/// Errors when this PC's clock is too far off for EOS to carry data.
pub async fn open_eos(peer: &str, fingerprint: &str) -> Result<String, String> {
    if !crate::eos::is_product_user_id(peer) {
        return Err("The join code's host id is not a valid EOS id".into());
    }
    crate::eos::check_clock().await?;
    open_target(Target::Eos { peer: peer.to_ascii_lowercase() }, fingerprint).await
}

/// Starts or reuses the proxy for one target and pin.
async fn open_target(target: Target, fingerprint: &str) -> Result<String, String> {
    let pin = CertPin::parse(fingerprint)?;
    let fingerprint = fingerprint.trim().to_ascii_lowercase();
    let key = match &target {
        Target::Tcp { endpoints, .. } => {
            let list: Vec<String> = endpoints.iter().map(|endpoint| format!("[{}]:{}", endpoint.host(), endpoint.port)).collect();
            format!("tcp:{}:{fingerprint}", list.join(","))
        }
        Target::Eos { peer } => format!("eos:{peer}:{fingerprint}"),
    };
    if let Some(origin) = lookup(&key) {
        return Ok(origin);
    }
    let (origin, stop) = start_proxy(target, pin).await?;
    let mut guard = lock();
    let map = guard.get_or_insert_with(HashMap::new);
    if let Some(existing) = map.get(&key) {
        let _ = stop.send(true);
        return Ok(existing.origin.clone());
    }
    let saved = origin.clone();
    map.insert(key, ProxySlot { origin, stop });
    Ok(saved)
}

/// Stops every proxy this process opened.
pub fn shutdown_all() {
    let mut guard = lock();
    if let Some(map) = guard.as_mut() {
        for slot in map.values() {
            let _ = slot.stop.send(true);
        }
        map.clear();
    }
}

/// Binds 127.0.0.1 and forwards each connection over pinned TLS. The returned origin carries a per-launch secret path
/// prefix; a caller without it (another program, a web page through DNS rebinding) is never tunnelled.
async fn start_proxy(target: Target, pin: CertPin) -> Result<(String, watch::Sender<bool>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| format!("Could not bind the TLS proxy: {error}"))?;
    let local_port = listener
        .local_addr()
        .map_err(|error| format!("Could not read the TLS proxy port: {error}"))?
        .port();
    let config = client_config(pin)?;
    let gate = Gate { prefix: format!("/gc-{}", new_token()?), host: format!("127.0.0.1:{local_port}") };
    let origin = format!("http://{}{}", gate.host, gate.prefix);
    let (stop, shutdown) = watch::channel(false);
    tokio::spawn(async move {
        accept_loop(listener, target, config, Arc::new(gate), shutdown).await;
    });
    Ok((origin, stop))
}

/// What a caller must present to use one proxy: its secret path prefix and its exact loopback `Host`.
#[derive(Debug)]
struct Gate {
    prefix: String,
    host: String,
}

/// Random bytes in a proxy's secret prefix.
const TOKEN_BYTES: usize = 16;
/// Largest request head the proxy reads before giving up on a caller.
const MAX_HEAD_BYTES: usize = 16 * 1024;
/// How long a caller has to send each request head.
const HEAD_WITHIN: std::time::Duration = std::time::Duration::from_secs(10);

/// A fresh random token as hex.
fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("Could not make the proxy token: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Reads one request head (through the blank line) from `reader`, keeping any bytes read past it in `buffer`.
async fn read_head<R: AsyncRead + Unpin>(reader: &mut R, buffer: &mut Vec<u8>) -> Option<Vec<u8>> {
    use tokio::io::AsyncReadExt as _;
    loop {
        if let Some(end) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            let head: Vec<u8> = buffer.drain(..end + 4).collect();
            return Some(head);
        }
        if buffer.len() > MAX_HEAD_BYTES {
            return None;
        }
        let mut chunk = [0u8; 4096];
        let read = tokio::time::timeout(HEAD_WITHIN, reader.read(&mut chunk)).await.ok()?.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
}

/// The head with the gate's prefix taken off its request target, when it carries the prefix and the gate's `Host`;
/// also its body length and whether it upgrades the connection.
fn admit(head: &[u8], gate: &Gate) -> Option<(Vec<u8>, usize, bool)> {
    let text = std::str::from_utf8(head).ok()?;
    let (request_line, headers) = text.split_once("\r\n")?;
    let mut parts = request_line.splitn(3, ' ');
    let (method, target, version) = (parts.next()?, parts.next()?, parts.next()?);
    let rest = target.strip_prefix(gate.prefix.as_str())?;
    if !(rest.is_empty() || rest.starts_with('/') || rest.starts_with('?')) {
        return None;
    }
    let mut host_ok = false;
    let mut length = 0usize;
    let mut upgrade = false;
    for line in headers.split("\r\n") {
        let Some((name, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "host" => host_ok = value.eq_ignore_ascii_case(&gate.host),
            "content-length" => length = value.parse().ok()?,
            "transfer-encoding" => return None,
            "upgrade" => upgrade = true,
            _ => {}
        }
    }
    if !host_ok {
        return None;
    }
    let path = if rest.is_empty() || rest.starts_with('?') { format!("/{rest}") } else { rest.to_owned() };
    Some((format!("{method} {path} {version}\r\n{headers}").into_bytes(), length, upgrade))
}

/// Forwards requests from the caller to the master, taking the gate's prefix off each one; after an upgrade every
/// further byte passes unchanged. Stops at the first request that fails the gate.
async fn forward_requests<R, W>(mut reader: R, mut writer: W, gate: &Gate, mut buffer: Vec<u8>, first: Vec<u8>)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    use tokio::io::AsyncReadExt as _;
    let mut head = Some(first);
    loop {
        let Some(raw) = head.take() else {
            match read_head(&mut reader, &mut buffer).await {
                Some(next) => head = Some(next),
                None => break,
            }
            continue;
        };
        let Some((rewritten, length, upgrade)) = admit(&raw, gate) else { break };
        if writer.write_all(&rewritten).await.is_err() {
            break;
        }
        if upgrade {
            if writer.write_all(&buffer).await.is_err() {
                break;
            }
            let _ = tokio::io::copy(&mut reader, &mut writer).await;
            break;
        }
        let mut left = length;
        let from_buffer = left.min(buffer.len());
        if writer.write_all(&buffer[..from_buffer]).await.is_err() {
            break;
        }
        buffer.drain(..from_buffer);
        left -= from_buffer;
        let mut chunk = [0u8; 8192];
        while left > 0 {
            let want = left.min(chunk.len());
            let Ok(read) = reader.read(&mut chunk[..want]).await else { return };
            if read == 0 || writer.write_all(&chunk[..read]).await.is_err() {
                return;
            }
            left -= read;
        }
    }
    let _ = writer.shutdown().await;
}

/// Accepts loopback clients until the proxy is stopped.
async fn accept_loop(
    listener: TcpListener,
    target: Target,
    config: Arc<ClientConfig>,
    gate: Arc<Gate>,
    mut shutdown: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { break };
                let target = target.clone();
                let config = config.clone();
                let gate = Arc::clone(&gate);
                tokio::spawn(async move {
                    if let Err(error) = tunnel(stream, &target, config, &gate).await {
                        crate::app_log::warn("proxy", &format!("{}: {error}", target.label()));
                    }
                });
            }
        }
    }
}

/// Checks the caller's first request against the gate, then connects it to the target over pinned TLS.
async fn tunnel(mut client: TcpStream, target: &Target, config: Arc<ClientConfig>, gate: &Gate) -> Result<(), String> {
    let mut buffer = Vec::new();
    let Some(first) = read_head(&mut client, &mut buffer).await else { return Ok(()) };
    if admit(&first, gate).is_none() {
        let _ = client.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        let _ = client.shutdown().await;
        return Ok(());
    }
    let opened = Opened { first, buffer, gate };
    match target {
        Target::Tcp { endpoints, preferred } => {
            let (tcp, endpoint) = connect_any(endpoints, preferred).await?;
            let name = server_name(endpoint.host())?;
            pinned(client, opened, tcp, name, config).await
        }
        Target::Eos { peer } => {
            let stream = crate::eos::dial(peer).await?;
            // The pin is the only trust check, so any name works for the relayed stream.
            pinned(client, opened, stream, server_name("localhost")?, config).await
        }
    }
}

/// Connects to the first endpoint that answers, starting with the one that answered last time.
async fn connect_any<'a>(endpoints: &'a [Endpoint], preferred: &AtomicUsize) -> Result<(TcpStream, &'a Endpoint), String> {
    let start = preferred.load(Ordering::Relaxed);
    let mut last = String::from("no address");
    for offset in 0..endpoints.len() {
        let index = (start + offset) % endpoints.len();
        let endpoint = &endpoints[index];
        match timeout(CONNECT_WITHIN, TcpStream::connect((endpoint.host(), endpoint.port))).await {
            Ok(Ok(stream)) => {
                preferred.store(index, Ordering::Relaxed);
                return Ok((stream, endpoint));
            }
            Ok(Err(error)) => last = error.to_string(),
            Err(_) => last = "no answer".into(),
        }
    }
    Err(format!("Could not reach the campaign server: {last}"))
}

/// A caller's admitted first request and the bytes read past it.
struct Opened<'a> {
    first: Vec<u8>,
    buffer: Vec<u8>,
    gate: &'a Gate,
}

/// Forwards `client`'s requests onto a TLS session over `io` that only trusts the pinned certificate, and the
/// master's replies back unchanged.
async fn pinned<S: AsyncRead + AsyncWrite + Unpin>(
    client: TcpStream,
    opened: Opened<'_>,
    io: S,
    name: ServerName<'static>,
    config: Arc<ClientConfig>,
) -> Result<(), String> {
    let tls = timeout(HANDSHAKE_WITHIN, TlsConnector::from(config).connect(name, io))
        .await
        .map_err(|_| format!("No TLS answer from the campaign server within {} s", HANDSHAKE_WITHIN.as_secs()))?
        .map_err(|error| format!("TLS handshake or certificate pin failed: {error}"))?;
    let (client_read, mut client_write) = client.into_split();
    let (mut tls_read, tls_write) = tokio::io::split(tls);
    let up = forward_requests(client_read, tls_write, opened.gate, opened.buffer, opened.first);
    let down = async {
        let _ = tokio::io::copy(&mut tls_read, &mut client_write).await;
        let _ = client_write.shutdown().await;
    };
    tokio::join!(up, down);
    Ok(())
}

/// Builds a TLS name from a host or IP. The pin replaces name checks.
fn server_name(host: &str) -> Result<ServerName<'static>, String> {
    ServerName::try_from(host.to_string()).map_err(|_| format!("Invalid host {host}"))
}

/// Client config whose only trust decision is the certificate pin.
fn client_config(pin: CertPin) -> Result<Arc<ClientConfig>, String> {
    let installed = rustls::crypto::ring::default_provider();
    let _ = installed.install_default();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = Arc::new(FingerprintVerifier {
        pin,
        provider: provider.clone(),
    });
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

/// Returns the origin when this target is already proxied.
fn lookup(key: &str) -> Option<String> {
    lock()
        .as_ref()
        .and_then(|map| map.get(key).map(|slot| slot.origin.clone()))
}

/// Locks the proxy table, recovering from a poisoned lock.
fn lock() -> MutexGuard<'static, Option<HashMap<String, ProxySlot>>> {
    PROXIES.lock().unwrap_or_else(|poison| poison.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    /// Lowercase SHA-256 hex of `bytes`.
    fn sha256_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
    /// Verifier under test, using the ring provider.
    fn verifier(pin: CertPin) -> FingerprintVerifier {
        let _ = rustls::crypto::ring::default_provider().install_default();
        FingerprintVerifier {
            pin,
            provider: Arc::new(rustls::crypto::ring::default_provider()),
        }
    }

    #[test]
    fn pin_accepts_only_the_same_bytes() {
        let der = b"leaf-certificate-bytes";
        let pin = CertPin::parse(&sha256_hex(der)).expect("pin");
        assert!(pin.matches(der));
        assert!(!pin.matches(b"other-certificate"));
        assert!(CertPin::parse("abc").is_err());
        assert!(CertPin::parse(&"zz".repeat(32)).is_err());
    }

    #[test]
    fn verifier_rejects_a_different_certificate() {
        let der = b"expected-leaf";
        let pin = CertPin::parse(&sha256_hex(der)).expect("pin");
        let checker = verifier(pin);
        let name = ServerName::try_from("localhost").expect("name");
        let good = CertificateDer::from(der.to_vec());
        assert!(checker
            .verify_server_cert(&good, &[], &name, &[], UnixTime::now())
            .is_ok());
        let bad = CertificateDer::from(b"different-leaf".to_vec());
        assert!(checker
            .verify_server_cert(&bad, &[], &name, &[], UnixTime::now())
            .is_err());
    }

    #[test]
    fn dial_host_uses_loopback_for_wildcards() {
        assert_eq!(dial_host("0.0.0.0"), "127.0.0.1");
        assert_eq!(dial_host("::"), "127.0.0.1");
        assert_eq!(dial_host("192.168.1.20"), "192.168.1.20");
        assert_eq!(plain_http_origin("::1", 8000), "http://[::1]:8000");
    }

    #[tokio::test]
    async fn open_binds_loopback_and_reuses_the_port() {
        let fingerprint = "ab".repeat(32);
        let first = open("127.0.0.1", 9, &fingerprint).await.expect("proxy");
        let second = open("127.0.0.1", 9, &fingerprint).await.expect("reuse");
        assert!(first.starts_with("http://127.0.0.1:"));
        assert_eq!(first, second);
        assert!(open("127.0.0.1", 9, "nope").await.is_err());
        shutdown_all();
    }

    const FIXTURE_CERT: &str = include_str!("../tests/fixtures/pin-test-cert.pem");
    const FIXTURE_KEY: &str = include_str!("../tests/fixtures/pin-test-key.pem");

    /// Starts a TLS server that answers one read with `pong`; returns its port and cert pin.
    async fn spawn_tls_pong() -> (u16, String) {
        use rustls::pki_types::pem::PemObject;
        use rustls::pki_types::PrivateKeyDer;
        use rustls::ServerConfig;
        use tokio::io::AsyncReadExt;
        let _ = rustls::crypto::ring::default_provider().install_default();
        let cert = CertificateDer::from_pem_slice(FIXTURE_CERT.as_bytes()).expect("cert");
        let pin = sha256_hex(cert.as_ref());
        let key = PrivateKeyDer::from_pem_slice(FIXTURE_KEY.as_bytes()).expect("key");
        let config = ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .expect("server config");
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else { break };
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                    let mut buf = [0u8; 64];
                    if tls.read(&mut buf).await.unwrap_or(0) > 0 {
                        let _ = tls.write_all(b"pong").await;
                        let _ = tls.flush().await;
                    }
                });
            }
        });
        (port, pin)
    }

    /// Sends one request through a proxy origin (with its secret prefix) and returns what came back.
    async fn ping_through(origin: &str) -> Vec<u8> {
        use tokio::io::AsyncReadExt;
        let rest = origin.trim_start_matches("http://");
        let (addr, prefix) = rest.split_once('/').map_or((rest, String::new()), |(addr, path)| (addr, format!("/{path}")));
        let mut stream = TcpStream::connect(addr).await.expect("connect proxy");
        let _ = stream.write_all(format!("GET {prefix}/ping HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes()).await;
        let mut out = Vec::new();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read_to_end(&mut out)).await;
        out
    }

    /// A local program that connects to the proxy without the app's per-launch token is not tunnelled to the host.
    #[tokio::test]
    async fn a_caller_without_the_proxy_token_is_not_tunnelled() {
        use tokio::io::AsyncReadExt;
        let (port, pin) = spawn_tls_pong().await;
        let origin = open("127.0.0.1", port, &pin).await.expect("pinned proxy");
        let addr = origin.trim_start_matches("http://").split('/').next().unwrap_or_default().to_owned();
        let mut stream = TcpStream::connect(&addr).await.expect("connect proxy");
        let _ = stream.write_all(format!("GET /v1/campaigns HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes()).await;
        let mut out = Vec::new();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), stream.read_to_end(&mut out)).await;
        shutdown_all();
        assert!(!out.starts_with(b"pong"), "an untokened local caller reached the host");
    }

    #[tokio::test]
    async fn proxy_forwards_bytes_only_for_the_pinned_certificate() {
        let (port, pin) = spawn_tls_pong().await;
        let good = open("127.0.0.1", port, &pin).await.expect("pinned proxy");
        assert!(ping_through(&good).await.starts_with(b"pong"));
        let wrong = open("127.0.0.1", port, &"0".repeat(64)).await.expect("wrong proxy");
        assert!(ping_through(&wrong).await.is_empty());
        shutdown_all();
    }

    #[tokio::test]
    async fn connect_falls_back_to_the_next_address_and_remembers_it() {
        let open = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = open.local_addr().expect("addr").port();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").expect("bind").local_addr().expect("addr").port();
        let endpoints = [Endpoint::new("127.0.0.1", closed), Endpoint::new("127.0.0.1", port)];
        let preferred = AtomicUsize::new(0);
        let (_, reached) = connect_any(&endpoints, &preferred).await.expect("second address answers");
        assert_eq!(reached.port, port);
        assert_eq!(preferred.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn endpoint_hosts_drop_ipv6_brackets() {
        assert_eq!(Endpoint::new("[2001:db8::1]", 1).host(), "2001:db8::1");
        assert_eq!(Endpoint::new("2001:db8::1", 1).host(), "2001:db8::1");
        assert_eq!(Endpoint::new("example.org", 1).host(), "example.org");
    }
}
