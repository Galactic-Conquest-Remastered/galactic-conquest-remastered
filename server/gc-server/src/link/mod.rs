//! The live link to a battle plugin: battle chat up, campaign chat down, and match events from a
//! plugin that cannot POST. Self-hosted, the plugin dials the master's loopback port ([`serve`]);
//! dedicated, the plugin listens and the master dials in ([`dial`]). Either way the side that dials
//! sends the match key and secret first, and the other side checks them.

mod dial;
mod lines;
mod listener;

use std::sync::Arc;

use gc_battle::link::Message;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _, WriteHalf};
use tokio::sync::mpsc;
use tracing::debug;

pub use dial::{Dialer, dial};
pub use listener::serve;

use crate::inbox::Request;
use lines::Lines;

/// Lines queued for one plugin before the campaign stops queueing more. Chat is the only traffic
/// down the link, so this is many seconds of it; a plugin that falls this far behind is stuck.
const OUTBOX: usize = 64;

/// The campaign's end of an open link: queues lines for the plugin.
#[derive(Debug, Clone)]
pub struct LinkHandle {
    outbox: mpsc::Sender<Arc<str>>,
}

impl LinkHandle {
    /// Queues one message for the plugin; false when the link is closed or stuck.
    #[must_use]
    pub fn send(&self, message: &Message) -> bool {
        self.outbox.try_send(Arc::from(message.to_line())).is_ok()
    }
}

/// Serves one authenticated link until either side closes it or its campaign stops.
async fn run<S>(mut lines: Lines<tokio::io::ReadHalf<S>>, mut write: WriteHalf<S>, match_key: String, campaign: mpsc::WeakSender<Request>)
where
    S: AsyncRead + AsyncWrite,
{
    let (outbox, mut queued) = mpsc::channel(OUTBOX);
    if !deliver(&campaign, Request::LinkOpened { match_key: match_key.clone(), link: LinkHandle { outbox } }).await {
        return;
    }
    loop {
        tokio::select! {
            line = lines.next() => match line {
                Some(line) => if !forward(&campaign, &match_key, &line).await { break },
                None => break,
            },
            down = queued.recv() => match down {
                Some(text) => if write.write_all(text.as_bytes()).await.is_err() { break },
                None => break,
            },
        }
    }
    debug!("link.closed");
}

/// Hands one plugin line to the campaign; false when the campaign has stopped.
async fn forward(campaign: &mpsc::WeakSender<Request>, match_key: &str, line: &str) -> bool {
    let request = match Message::parse(line) {
        Ok(Message::Said(said)) => Request::BattleChat { match_key: match_key.to_owned(), said },
        Ok(Message::Event(event)) => Request::PluginEvent { event },
        Ok(Message::Hello(_) | Message::Show(_) | Message::Roster(_)) => return true,
        Err(err) => {
            debug!(error = %err, "link.line.unreadable");
            return true;
        }
    };
    deliver(campaign, request).await
}

/// Sends a request to the campaign if it still runs.
async fn deliver(campaign: &mpsc::WeakSender<Request>, request: Request) -> bool {
    match campaign.upgrade() {
        Some(inbox) => inbox.send(request).await.is_ok(),
        None => false,
    }
}
