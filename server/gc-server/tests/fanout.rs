//! What each socket is sent: one snapshot per health sweep, none for a command that changes nothing, and a
//! `closed` frame before a stuck socket is dropped.

mod server_support;

use std::time::Duration;

use futures_util::{SinkExt as _, Stream, StreamExt as _};
use gc_server::config::Tuning;
use gc_server::store::CampaignDir;
use serde_json::{Value, json};
use server_support::{Client, player_row, start, start_tuned};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

/// A health sweep interval long enough that no sweep runs while a test arranges its seats.
const SLOW_SWEEP: Duration = Duration::from_secs(20);

/// Moves tokio's clock past one health sweep, lets the campaign run it, then lets real time run again.
async fn run_one_sweep() {
    tokio::time::pause();
    tokio::time::advance(SLOW_SWEEP + Duration::from_millis(100)).await;
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
    tokio::time::resume();
}

/// True when every seat in `ids` has a player row in the snapshot that `check` accepts.
fn all_show(snapshot: &Value, ids: &[String], check: impl Fn(&Value) -> bool) -> bool {
    ids.iter().all(|id| player_row(snapshot, id).is_some_and(&check))
}

#[tokio::test]
async fn one_health_sweep_that_changes_many_seats_sends_each_socket_one_snapshot() {
    let data = tempfile::tempdir().unwrap();
    let running = start_tuned(data.path(), json!({}), Tuning { health_every: SLOW_SWEEP, ..Tuning::default() }).await;
    let client = Client::new(&running);
    let watcher = client.join("Watcher").await;
    let mut watcher_ws = client.socket(&watcher).await;
    watcher_ws.next_of("snapshot").await;
    let mut ids = Vec::new();
    for name in ["One", "Two", "Three", "Four"] {
        let seat = client.join(name).await;
        let mut ws = client.socket(&seat).await;
        ws.next_of("snapshot").await;
        ws.close().await;
        ids.push(seat.0);
    }
    let offline = watcher_ws.snapshot_where(Duration::from_secs(5), |snapshot| all_show(snapshot, &ids, |row| row["connected"] == false)).await;
    assert!(offline.is_some(), "arrange: the closed seats never showed offline");
    watcher_ws.ping().await;
    watcher_ws.next_of("pong").await;
    watcher_ws.frames_within(Duration::from_millis(200)).await;

    run_one_sweep().await;
    let snapshots: Vec<Value> =
        watcher_ws.frames_within(Duration::from_secs(1)).await.into_iter().filter(|frame| frame["type"] == "snapshot").collect();

    let swept = snapshots.last().is_some_and(|last| all_show(last, &ids, |row| row["health"]["status"] == "losing"));
    assert!(swept, "arrange: the sweep did not mark the closed seats losing");
    assert!(snapshots.len() <= 1, "one health sweep sent one socket {} snapshots", snapshots.len());
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_command_that_changes_nothing_visible_sends_no_snapshot_and_queues_no_save() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let seat = client.join("Syncing").await;
    let mut ws = client.socket(&seat).await;
    ws.next_of("snapshot").await;
    let sync = json!({ "type": "reportModSync", "synced": 0, "total": 0, "status": "synced" });
    ws.command(1, sync.clone()).await;
    let first = ws.until_reply(1).await;
    assert_eq!(first.last().unwrap()["type"], "ack", "arrange: the first report was refused: {first:?}");
    let version = first.iter().rev().find(|frame| frame["type"] == "snapshot").expect("arrange: the first report changed nothing")["version"].clone();

    ws.command(2, sync).await;
    let second = ws.until_reply(2).await;
    tokio::time::sleep(Duration::from_millis(300)).await;

    let saved: Value = serde_json::from_slice(&std::fs::read(CampaignDir::new(data.path(), &client.campaign).state()).unwrap()).unwrap();
    assert!(second.iter().all(|frame| frame["type"] != "snapshot"), "a report that changed nothing sent a snapshot");
    assert_eq!(saved["version"], version, "a report that changed nothing queued a save");
    running.shutdown.send_replace(true);
}

/// Reads one spammer's frames until its socket ends, raising `dropped` once a snapshot shows `stuck` offline.
async fn watch_for_drop<S, E>(mut frames: S, stuck: String, dropped: watch::Sender<bool>)
where
    S: Stream<Item = Result<Message, E>> + Unpin,
{
    while let Some(Ok(frame)) = frames.next().await {
        let Message::Text(text) = frame else { continue };
        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if value["type"] == "snapshot" && player_row(&value, &stuck).is_some_and(|row| row["connected"] == false) {
            dropped.send_replace(true);
        }
    }
}

#[tokio::test]
async fn a_socket_dropped_for_a_full_outbox_is_sent_a_closed_frame_first() {
    let data = tempfile::tempdir().unwrap();
    let running = start_tuned(data.path(), json!({}), Tuning { outbox_frames: 4, ..Tuning::default() }).await;
    let client = Client::new(&running);
    let stuck = client.join("Stuck").await;
    let mut stuck_ws = client.socket(&stuck).await;
    stuck_ws.next_of("snapshot").await;
    let (dropped_tx, dropped) = watch::channel(false);
    let mut spammers = Vec::new();
    for n in 0..6 {
        let (sink, frames) = client.socket(&client.join(&format!("Spam{n}")).await).await.0.split();
        tokio::spawn(watch_for_drop(frames, stuck.0.clone(), dropped_tx.clone()));
        spammers.push(sink);
    }

    let mut id = 0u64;
    for _ in 0..300 {
        for sink in &mut spammers {
            id += 1;
            let status = if id.is_multiple_of(2) { "synced" } else { "downloading" };
            let sync = json!({ "type": "reportModSync", "synced": 0, "total": 0, "status": status });
            let _ = sink.send(Message::Text(json!({ "type": "command", "id": id, "command": sync }).to_string())).await;
        }
        if *dropped.borrow() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(35)).await;
    }
    assert!(*dropped.borrow(), "arrange: the socket that never reads was never dropped");
    let frames = stuck_ws.frames_within(Duration::from_secs(10)).await;

    assert_eq!(frames.last().map(|frame| frame["type"].clone()), Some(json!("closed")), "a stuck socket was dropped without a closed frame");
    running.shutdown.send_replace(true);
}
