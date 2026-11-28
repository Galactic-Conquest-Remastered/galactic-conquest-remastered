//! Saves on disk: a corrupt save beside a good one, two servers on one data dir, and retrying a failed write.

mod server_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::path::Path;
use std::time::Duration;

use gc_server::config::Env;
use gc_server::seats::Seats;
use gc_server::server;
use gc_server::store::{CampaignDir, SCHEMA_VERSION, Save, Saver};
use serde_json::json;
use server_support::{Client, config, content_dir, start, stop};
use support::{Driver, Options};

/// Starts a server over `data` without panicking when it refuses to start.
async fn try_start(data: &Path) -> anyhow::Result<server::Running> {
    server::start(config(data, json!({})), &content_dir(), &Env::default()).await
}

#[tokio::test]
async fn one_corrupt_save_next_to_a_good_campaign_does_not_stop_the_server() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let good = running.ready.match_id.clone();
    stop(running).await;
    let corrupt = CampaignDir::new(data.path(), "corrupt-campaign");
    std::fs::create_dir_all(corrupt.path()).unwrap();
    std::fs::write(corrupt.state(), b"{ this is not a save").unwrap();

    let running = try_start(data.path()).await.unwrap_or_else(|err| panic!("one corrupt state.json stopped the server: {err:#}"));

    let info = reqwest::get(format!("http://127.0.0.1:{}/v1/campaigns/{good}/info", running.port)).await.unwrap();
    assert_eq!(info.status().as_u16(), 200, "the good campaign is not served next to a corrupt one");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_second_server_on_the_same_data_dir_leaves_the_live_save_alone() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let seat = client.join("Live").await;
    let mut ws = client.socket(&seat).await;
    ws.next_of("snapshot").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    ws.ping().await;
    ws.next_of("pong").await;
    let state = CampaignDir::new(data.path(), &client.campaign).state();
    let live = std::fs::read(&state).unwrap();

    let second = try_start(data.path()).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let after = std::fs::read(&state).unwrap();

    assert!(after == live, "a second server on the same data dir overwrote the live server's save");
    if let Ok(second) = second {
        second.shutdown.send_replace(true);
    }
    running.shutdown.send_replace(true);
}

/// A save of a fresh lobby.
fn lobby_save() -> Save {
    Save { schema_version: SCHEMA_VERSION, version: 1, campaign: Driver::lobby(&Options::default()).campaign, seats: Seats::default() }
}

#[tokio::test]
async fn a_save_that_failed_is_retried_once_the_target_is_writable() {
    let dir = tempfile::tempdir().unwrap();
    let blocker = dir.path().join("campaign");
    std::fs::write(&blocker, b"a file where the campaign folder belongs").unwrap();
    let target = blocker.join("state.json");
    let saver = Saver::start(target.clone());
    saver.save(&lobby_save()).unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!target.exists(), "arrange: the blocked save was written");

    std::fs::remove_file(&blocker).unwrap();
    tokio::time::pause();
    for _ in 0..60 {
        tokio::time::advance(Duration::from_secs(1)).await;
    }
    tokio::time::resume();
    let mut written = false;
    for _ in 0..20 {
        written = target.exists();
        if written {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    assert!(written, "a save that failed was never retried after its target became writable");
    saver.finish().await;
}
