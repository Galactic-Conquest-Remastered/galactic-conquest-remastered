//! The dedicated link dialer: connects to a plugin listening in a battle container and redials when
//! the container restarts, until dropped.

use std::net::SocketAddr;
use std::time::Duration;

use gc_battle::link::{Hello, MAX_LINE_BYTES, Message};
use tokio::io::AsyncWriteExt as _;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tracing::debug;

use super::{Lines, run};
use crate::inbox::Request;

/// Wait between dial attempts. The container's game takes far longer than this to boot, so a short
/// wait costs nothing; a longer one delays chat after a restart.
const REDIAL_EVERY: Duration = Duration::from_secs(2);

/// A running dial loop; dropping it stops the loop and closes the link.
#[derive(Debug)]
pub struct Dialer {
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Dialer {
    /// Stops dialing and closes any open link.
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Keeps a link to the plugin listening at `addr` for the match `hello` names, until the dialer is
/// dropped or the campaign stops.
#[must_use]
pub fn dial(addr: SocketAddr, hello: Hello, campaign: mpsc::WeakSender<Request>) -> Dialer {
    let task = tokio::spawn(async move {
        while campaign.upgrade().is_some() {
            match TcpStream::connect(addr).await {
                Ok(stream) => session(stream, &hello, campaign.clone()).await,
                Err(err) => debug!(error = %err, "link.dial.failed"),
            }
            tokio::time::sleep(REDIAL_EVERY).await;
        }
    });
    Dialer { task }
}

/// Proves the secret to the plugin, then serves the link until it closes.
async fn session(stream: TcpStream, hello: &Hello, campaign: mpsc::WeakSender<Request>) {
    let (read, mut write) = tokio::io::split(stream);
    if write.write_all(Message::Hello(hello.clone()).to_line().as_bytes()).await.is_err() {
        return;
    }
    run(Lines::new(read, MAX_LINE_BYTES), write, hello.match_key.clone(), campaign).await;
}
