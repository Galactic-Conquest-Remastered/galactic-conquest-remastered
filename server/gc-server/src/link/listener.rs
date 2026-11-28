//! The self-hosted link listener: a loopback port the plugin in the host's own game dials.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use gc_battle::link::{MAX_LINE_BYTES, Message};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::time::timeout;
use tracing::{debug, warn};

use super::{Lines, run};
use crate::ingest::Ingest;

/// Time a new connection has to send its hello. The plugin sends it as soon as it connects.
const HELLO_WITHIN: Duration = Duration::from_secs(5);
/// Longest line read before the hello is checked; a hello is far shorter, and a stranger may not make
/// the master buffer more.
const HELLO_MAX_BYTES: usize = 1024;
/// Links open at once. One battle runs at a time, so a few cover a redial overlapping a stale link;
/// more would let a local process hold sockets open.
const MAX_LINKS: usize = 8;

/// Binds `127.0.0.1` on a free port and accepts plugin links for armed matches; returns the port.
///
/// # Errors
/// Fails when the port cannot be bound.
pub async fn serve(ingest: Arc<Ingest>) -> anyhow::Result<u16> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).await?;
    let port = listener.local_addr()?.port();
    let slots = Arc::new(Semaphore::new(MAX_LINKS));
    tokio::spawn(async move {
        loop {
            let stream = match listener.accept().await {
                Ok((stream, _)) => stream,
                Err(err) => {
                    warn!(error = %err, "link.accept.failed");
                    continue;
                }
            };
            let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
                debug!("link.accept.full");
                continue;
            };
            let ingest = Arc::clone(&ingest);
            tokio::spawn(async move {
                accept(stream, &ingest).await;
                drop(slot);
            });
        }
    });
    Ok(port)
}

/// Checks a connection's hello against the armed matches, then serves it.
async fn accept(stream: TcpStream, ingest: &Ingest) {
    let (read, write) = tokio::io::split(stream);
    let mut lines = Lines::new(read, HELLO_MAX_BYTES);
    let Ok(Some(first)) = timeout(HELLO_WITHIN, lines.next()).await else {
        debug!("link.hello.missing");
        return;
    };
    let Ok(Message::Hello(hello)) = Message::parse(&first) else {
        debug!("link.hello.unreadable");
        return;
    };
    let Some(campaign) = ingest.route(&hello.match_key, Some(&hello.secret)) else {
        debug!("link.hello.refused");
        return;
    };
    lines.set_limit(MAX_LINE_BYTES);
    run(lines, write, hello.match_key, campaign).await;
}
