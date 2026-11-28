//! One campaign's battle reconciler wired to test inboxes, shared by the battle test files.

#![allow(dead_code, reason = "each test file uses a different subset of the harness")]

use std::sync::Arc;

use gc_server::battle::{BattleHost, Battles, Launched, PluginPorts, Reporting};
use gc_server::inbox::Request;
use gc_server::ingest::Ingest;
use tokio::sync::mpsc;

/// Kyber's player cap in these tests.
const MAX_PLAYERS: u32 = 40;

/// One campaign's battles, with the inboxes its plugin events and launch results arrive in.
pub struct Harness {
    /// The reconciler under test.
    pub battles: Battles,
    /// Plugin events routed to the campaign.
    pub requests: mpsc::Receiver<Request>,
    launched: mpsc::UnboundedReceiver<Launched>,
    _inbox: mpsc::Sender<Request>,
}

impl Harness {
    /// Battles on `host`, with plugin events routed through `ingest` on `port`.
    #[must_use]
    pub fn new(host: BattleHost, ingest: Arc<Ingest>, port: u16) -> Self {
        let (inbox, requests) = mpsc::channel(8);
        let (results, launched) = mpsc::unbounded_channel();
        let battles = Battles::new(host, Reporting::new(ingest, PluginPorts { ingest: port, link: 1 }, inbox.downgrade(), results), MAX_PLAYERS);
        Self { battles, requests, launched, _inbox: inbox }
    }

    /// Battles on `host` with an ingest that is not listening.
    #[must_use]
    pub fn offline(host: BattleHost) -> Self {
        Self::new(host, Arc::new(Ingest::default()), 1)
    }

    /// The next launch result.
    ///
    /// # Panics
    /// When the result channel closed.
    pub async fn next_launch(&mut self) -> Launched {
        self.launched.recv().await.expect("no launch result")
    }
}
