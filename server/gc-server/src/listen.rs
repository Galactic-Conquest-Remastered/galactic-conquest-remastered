//! The public listener: optional TLS, caps on open connections overall and per address, and
//! slow-client timeouts. HTTP/1 only, so no protocol sniff can wait on a silent client.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::Router;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::{Semaphore, watch};
use tokio_rustls::TlsAcceptor;
use tower::ServiceExt as _;
use tracing::debug;

use crate::address::Key;
use crate::http::Peer;

/// Most connections open at once; more are refused at accept.
const MAX_CONNECTIONS: usize = 512;
/// Most connections one client (an IPv4 address or an IPv6 /64) may hold open. A client needs a few HTTP connections plus up
/// to two sockets per seat, so this leaves room for a couple of players behind one NAT while it takes
/// 32 addresses, not 16, to fill [`MAX_CONNECTIONS`].
const MAX_PER_ADDRESS: usize = 16;
/// Time a client has to finish the TLS handshake.
const HANDSHAKE_WITHIN: Duration = Duration::from_secs(10);
/// Time a client has to send its request headers.
const HEADERS_WITHIN: Duration = Duration::from_secs(10);

/// Serves `router` on `listener` until `shutdown` turns true.
pub async fn serve(listener: TcpListener, tls: Option<TlsAcceptor>, router: Router, mut shutdown: watch::Receiver<bool>) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let per_address = Arc::new(Mutex::new(HashMap::new()));
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            _ = shutdown.wait_for(|stop| *stop) => break,
        };
        let Ok((stream, addr)) = accepted else {
            continue;
        };
        let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
            debug!(peer = %addr, "listen.refused.capacity");
            continue;
        };
        let Some(seat) = PerAddress::claim(&per_address, addr.ip()) else {
            debug!(peer = %addr, "listen.refused.per_address");
            continue;
        };
        let (tls, router) = (tls.clone(), router.clone());
        tokio::spawn(async move {
            let (_slot, _seat) = (slot, seat);
            let _ = stream.set_nodelay(true);
            match tls {
                Some(acceptor) => {
                    let Ok(Ok(stream)) = tokio::time::timeout(HANDSHAKE_WITHIN, acceptor.accept(stream)).await else { return };
                    connection(stream, Peer { addr, tls: true }, router).await;
                }
                None => connection(stream, Peer { addr, tls: false }, router).await,
            }
        });
    }
}

/// Serves HTTP/1 (with WebSocket upgrades) on one accepted stream.
async fn connection<S>(stream: S, peer: Peer, router: Router)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let service = router.map_request(move |mut request: axum::http::Request<Incoming>| {
        request.extensions_mut().insert(peer);
        request
    });
    let served = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADERS_WITHIN)
        .serve_connection(TokioIo::new(stream), TowerToHyperService::new(service))
        .with_upgrades()
        .await;
    if let Err(err) = served {
        debug!(peer = %peer.addr, error = %err, "listen.connection.ended");
    }
}

/// Open connections per client (an IPv4 address or an IPv6 /64).
type Counts = Arc<Mutex<HashMap<Key, usize>>>;

/// One counted connection from a client; dropping it frees the count.
struct PerAddress {
    counts: Counts,
    key: Key,
}

impl PerAddress {
    /// Counts a connection from `ip`, or `None` when that client already holds its share.
    fn claim(counts: &Counts, ip: IpAddr) -> Option<Self> {
        let key = Key::of(ip);
        let mut table = counts.lock().unwrap_or_else(PoisonError::into_inner);
        let open = table.entry(key).or_insert(0);
        if *open >= MAX_PER_ADDRESS {
            return None;
        }
        *open += 1;
        Some(Self { counts: Arc::clone(counts), key })
    }
}

impl Drop for PerAddress {
    /// Frees the count, forgetting clients with none left.
    fn drop(&mut self) {
        let mut table = self.counts.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(open) = table.get_mut(&self.key) {
            *open = open.saturating_sub(1);
            if *open == 0 {
                table.remove(&self.key);
            }
        }
    }
}

/// The port a listener is bound to; 0 when the socket cannot say.
#[must_use]
pub fn bound_port(listener: &TcpListener) -> u16 {
    listener.local_addr().map_or(0, |addr: SocketAddr| addr.port())
}
