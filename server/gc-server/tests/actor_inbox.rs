//! A campaign actor driven through its handle directly, to fill its inbox.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::sync::Arc;
use std::time::Duration;

use gc_content::Side;
use gc_domain::PlayerId;
use gc_server::actor::{self, BattleSetup, Process, Shared, Stored};
use gc_server::battle::{BattleHost, PluginPorts};
use gc_server::chat::Chat;
use gc_server::config::{HostingMode, Tuning};
use gc_server::inbox::Connection;
use gc_server::ingest::Ingest;
use gc_server::saves::SaveSlots;
use gc_server::seats::Seats;
use gc_server::store::{CampaignDir, SCHEMA_VERSION, Save, Saver};
use serde_json::Value;
use support::{Driver, Options, seat};
use tokio::sync::watch;

/// More heartbeats than the campaign's inbox holds (256 requests).
const MORE_THAN_THE_INBOX: usize = 300;

/// Shared process facts for one test actor: no battles, local hosting, health swept every 50 ms.
fn shared() -> Arc<Shared> {
    let battles = BattleSetup {
        host: BattleHost::Manual,
        ingest: Arc::new(Ingest::default()),
        ports: PluginPorts { ingest: 1, link: 1 },
        kyber_max_players: 40,
    };
    let tuning = Tuning { health_every: Duration::from_millis(50), ..Tuning::default() };
    let process = Process { hosting_mode: HostingMode::Local, join_password_required: false, shutdown: watch::channel(false).0, tuning };
    Arc::new(Shared::new(Arc::new(support::content()), battles, process))
}

/// A lobby with one seat saved under `dir`; returns what the actor loads and the seat's credentials.
fn stored(dir: &CampaignDir) -> (Stored, PlayerId, String) {
    let driver = Driver::lobby(&Options { seats: vec![seat(0, Side::A)], ..Options::default() });
    let mut seats = Seats::default();
    let (player, token) = seats.issue();
    let save = Save { schema_version: SCHEMA_VERSION, version: 1, campaign: driver.campaign, seats };
    let stored = Stored { save, saver: Saver::start(dir.state()), chat: Chat::open(dir.chat()).unwrap(), slots: SaveSlots::new(dir) };
    (stored, player, token)
}

/// The round trip the latest snapshot within three seconds shows for `player`, stopping early at `wanted`.
async fn shown_rtt(connection: &mut Connection, player: PlayerId, wanted: u64) -> Option<u64> {
    let mut shown = None;
    let search = async {
        while let Some(frame) = connection.next_frame().await {
            let frame: Value = serde_json::from_str(&frame).unwrap_or(Value::Null);
            let rows = frame["view"]["players"].as_array().cloned().unwrap_or_default();
            if let Some(row) = rows.iter().find(|row| row["id"] == player.to_string()) {
                shown = row["health"]["rttMs"].as_u64();
            }
            if shown == Some(wanted) {
                return;
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(3), search).await;
    shown
}

#[tokio::test]
async fn heartbeats_sent_while_the_inbox_is_full_are_not_lost() {
    let dir = tempfile::tempdir().unwrap();
    let (stored, player, token) = stored(&CampaignDir::new(dir.path(), "inbox"));
    let (handle, _task) = actor::spawn("inbox".to_owned(), stored, shared());
    let mut connection = handle.connect(player, token).await.unwrap();

    for _ in 0..MORE_THAN_THE_INBOX {
        handle.heartbeat(player, Some(10));
    }
    handle.heartbeat(player, Some(900));
    let shown = shown_rtt(&mut connection, player, 900).await;

    assert_eq!(shown, Some(900), "a heartbeat sent while the campaign's inbox was full was lost");
}
