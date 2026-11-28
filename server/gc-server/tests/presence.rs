//! Seat presence across restarts and claim windows: commander grace, unclaimed joins, and lobby side counts.

mod server_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::time::Duration;

use gc_content::Side;
use gc_domain::{Command, Health, HealthStatus, PlayerId};
use serde_json::{Value, json};
use server_support::{start_tuned, Client, Seat, Socket, commander_of, player_row, start, stop};
use support::{Driver, Options, seat};

/// How long a test waits for grace to run out and the change to reach a socket.
const GRACE_WAIT: Duration = Duration::from_secs(6);

/// Campaign settings with a one-second commander disconnect grace.
fn short_grace() -> Value {
    json!({ "campaign": { "gameplay": { "elections": { "commanderDisconnectGraceSeconds": 1 } } } })
}

/// The side seat `id` plays on in a snapshot.
fn side_of(snapshot: &Value, id: &str) -> String {
    player_row(snapshot, id).and_then(|row| row["side"].as_str()).unwrap_or_default().to_owned()
}

/// Logs `host` in as the host, opens its socket, starts the campaign, and returns the socket and the
/// first planning snapshot.
async fn host_and_start(client: &Client, host: &Seat) -> (Socket, Value) {
    let (status, body) = client.register_and_login(host).await;
    assert_eq!(status, 200, "arrange: host login failed: {body}");
    let mut socket = client.socket(host).await;
    socket.next_of("snapshot").await;
    socket.command(1, json!({ "type": "start" })).await;
    let planning = socket.snapshot_where(Duration::from_secs(5), |snapshot| snapshot["view"]["phase"] == "planning").await;
    (socket, planning.expect("arrange: the campaign did not start"))
}

#[tokio::test]
async fn after_a_restart_a_commander_who_never_returns_is_replaced_once_grace_runs_out() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), short_grace()).await;
    let client = Client::new(&running);
    let (host, rival, mate) = (client.join("Host").await, client.join("Rival").await, client.join("Mate").await);
    let _rival_ws = client.socket(&rival).await;
    let _mate_ws = client.socket(&mate).await;
    let (_host_ws, planning) = host_and_start(&client, &host).await;
    assert_eq!(side_of(&planning, &host.0), side_of(&planning, &mate.0), "arrange: host and mate share a side");
    let side = side_of(&planning, &host.0);
    let commander = commander_of(&planning, &side).expect("arrange: the side has a commander");
    let teammate = if commander == host.0 { mate.clone() } else { host.clone() };
    stop(running).await;

    let again = start(data.path(), short_grace()).await;
    let client = Client::new(&again);
    let _rival_ws = client.socket(&rival).await;
    let mut teammate_ws = client.socket(&teammate).await;
    let replaced = teammate_ws.snapshot_where(GRACE_WAIT, |snapshot| commander_of(snapshot, &side) == Some(teammate.0.clone())).await;

    assert!(replaced.is_some(), "after a restart a commander who never came back keeps the office past grace");
    again.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_late_joiner_seated_as_solo_commander_who_never_connects_loses_the_office_after_grace() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), short_grace()).await;
    let client = Client::new(&running);
    let (host, rival) = (client.join("Host").await, client.join("Rival").await);
    let mut rival_ws = client.socket(&rival).await;
    let (mut host_ws, planning) = host_and_start(&client, &host).await;
    let side = side_of(&planning, &rival.0);
    rival_ws.command(1, json!({ "type": "leave" })).await;
    rival_ws.next_of("closed").await;
    let late = client.join("Late").await;
    let seated = host_ws.snapshot_where(Duration::from_secs(3), |snapshot| commander_of(snapshot, &side) == Some(late.0.clone())).await;
    assert!(seated.is_some(), "arrange: the late joiner was not seated as the empty side's commander");
    let (mate, other) = (client.join("Mate").await, client.join("Other").await);
    let (_mate_ws, _other_ws) = (client.socket(&mate).await, client.socket(&other).await);
    let mates = [mate.0.clone(), other.0.clone()];

    let replaced =
        host_ws.snapshot_where(GRACE_WAIT, |snapshot| commander_of(snapshot, &side).is_some_and(|commander| mates.contains(&commander))).await;

    assert!(replaced.is_some(), "a late joiner who never connected holds the commander office past grace");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_join_answered_just_before_a_restart_whose_client_never_connects_is_withdrawn_after_the_claim_window() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let ghost = Client::new(&running).join("Ghost").await;
    stop(running).await;
    let short_claim = gc_server::config::Tuning { claim_window: Duration::from_millis(300), ..gc_server::config::Tuning::default() };
    let again = start_tuned(data.path(), json!({}), short_claim).await;

    tokio::time::sleep(Duration::from_millis(800)).await;
    let client = Client::new(&again);
    let viewer = client.join("Viewer").await;
    let mut socket = client.socket(&viewer).await;
    let withdrawn = socket.snapshot_where(Duration::from_secs(3), |snapshot| player_row(snapshot, &ghost.0).is_none()).await;

    assert!(withdrawn.is_some(), "a join from before the restart that never connected is never withdrawn");
    again.shutdown.send_replace(true);
}

#[tokio::test]
async fn before_the_start_a_seat_that_connected_then_disconnected_frees_its_side_slot() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "campaign": { "maxPlayers": 2 } })).await;
    let client = Client::new(&running);
    let gone = client.join("Gone").await;
    let mut gone_ws = client.socket(&gone).await;
    gone_ws.next_of("snapshot").await;
    gone_ws.close().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let _waiting = client.join("Waiting").await;

    let (status, body) = client.try_join("Next").await;

    assert_eq!(status, 200, "an offline lobby seat still holds its side slot: {body}");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn before_the_start_joins_inside_their_claim_window_count_toward_the_side_cap() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "campaign": { "maxPlayers": 2 } })).await;
    let client = Client::new(&running);
    client.join("First").await;
    client.join("Second").await;

    let (status, body) = client.try_join("Third").await;

    assert_eq!((status, body["error"]["code"].as_str()), (409, Some("full")), "unclaimed joins let a burst overfill the sides");
    running.shutdown.send_replace(true);
}

/// A started campaign with two players on side `a` and one on `b`.
fn crowded_side() -> Driver {
    Driver::started(&Options { seats: vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::A)], ..Options::default() })
}

#[test]
fn a_commander_who_reconnects_just_before_grace_ends_is_not_replaced() {
    let mut driver = crowded_side();
    let commander = driver.commander_seat(Side::A);
    let grace_ms = u64::from(driver.campaign.meta().settings.gameplay.elections.commander_disconnect_grace_seconds) * 1000;
    driver.presence(commander, false);
    let losing = Health { status: HealthStatus::Losing, losing_since: Some(driver.now()), ..Health::default() };
    driver.system(Command::Health { player: PlayerId::new(commander), health: losing }).unwrap();
    driver.advance(grace_ms - 500);
    driver.presence(commander, true);
    driver.advance(600);

    driver.system(Command::Tick).unwrap();

    assert_eq!(driver.commander_seat(Side::A), commander, "a commander back online before grace ended is still replaced");
}
