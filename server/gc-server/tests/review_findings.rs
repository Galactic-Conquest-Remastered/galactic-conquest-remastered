//! Review findings in the server shell, plus ported runtime spec cases (ws, tickets, presence, reconciler).

mod battle_support;
mod server_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use battle_support::Harness;
use gc_content::Side;
use gc_domain::PhaseName;
use gc_domain::{Command, HostStatus};
use gc_server::battle::{BattleHost, Shell, ShellQueue, Staging};
use gc_server::config::Secret;
use gc_server::http::Peer;
use gc_server::server::Running;
use serde_json::{Value, json};
use server_support::{Client, Socket, start};
use support::{Driver, Options};

/// Whether the snapshot shows seat `id` as connected.
fn shown_connected(snapshot: &Value, id: &str) -> bool {
    snapshot["view"]["players"].as_array().unwrap().iter().find(|row| row["id"] == id).unwrap()["connected"].as_bool().unwrap()
}

#[tokio::test]
async fn a_seat_that_never_opened_a_socket_is_not_shown_connected() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let host = Client::new(&running).join("Host").await;
    let guest = Client::new(&running).join("Guest").await;
    let mut ws = Client::new(&running).socket(&host).await;
    let snapshot = ws.next_of("snapshot").await;
    assert!(!shown_connected(&snapshot, &guest.0), "the guest joined over HTTP but has no socket");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn after_a_restart_seats_without_a_socket_are_not_shown_connected() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let host = Client::new(&running).join("Host").await;
    let guest = Client::new(&running).join("Guest").await;
    let mut guest_ws = Client::new(&running).socket(&guest).await;
    guest_ws.next_of("snapshot").await;
    running.shutdown.send_replace(true);
    running.done.await.unwrap();
    let again = start(data.path(), json!({})).await;
    let mut ws = Client::new(&again).socket(&host).await;
    let snapshot = ws.next_of("snapshot").await;
    assert!(!shown_connected(&snapshot, &guest.0), "nobody holds the guest's socket after the restart");
    again.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_socket_with_wrong_credentials_or_a_bad_first_frame_is_closed_unauthorized() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut wrong = Client::new(&running).socket(&(seat.0.clone(), "nope".into())).await;
    assert_eq!(wrong.next_of("closed").await["reason"], "unauthorized");
    let url = format!("ws://127.0.0.1:{}/v1/campaigns/{}/ws", running.port, running.ready.match_id);
    let (ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let mut ws = Socket(ws);
    ws.send(&json!({ "type": "ping", "sent": 1 })).await;
    assert_eq!(ws.next_of("closed").await["reason"], "unauthorized");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_flooding_socket_is_closed() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut ws = Client::new(&running).socket(&seat).await;
    ws.next_of("snapshot").await;
    for _ in 0..60 {
        if !ws.send_text(json!({ "type": "ping", "sent": 1 }).to_string()).await {
            break;
        }
    }
    assert_eq!(ws.next_of("closed").await["reason"], "flood");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_seat_that_left_cannot_open_a_new_socket() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let host = Client::new(&running).join("Host").await;
    let guest = Client::new(&running).join("Guest").await;
    let mut guest_ws = Client::new(&running).socket(&guest).await;
    guest_ws.next_of("snapshot").await;
    let mut host_ws = Client::new(&running).socket(&host).await;
    host_ws.next_of("snapshot").await;
    host_ws.send(&json!({ "type": "command", "id": 1, "command": { "type": "leave" } })).await;
    assert_eq!(host_ws.next_of("closed").await["reason"], "removed");
    let mut again = Client::new(&running).socket(&host).await;
    assert_eq!(again.next_of("closed").await["reason"], "unauthorized", "a seat that left cannot reconnect");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_seats_third_socket_replaces_its_oldest() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut first = Client::new(&running).socket(&seat).await;
    first.next_of("snapshot").await;
    let mut second = Client::new(&running).socket(&seat).await;
    second.next_of("snapshot").await;
    let mut third = Client::new(&running).socket(&seat).await;
    third.next_of("snapshot").await;
    assert_eq!(first.next_of("closed").await["reason"], "replaced");
    second.send(&json!({ "type": "ping", "sent": 1 })).await;
    second.next_of("pong").await;
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_seat_over_its_command_rate_is_refused_across_its_sockets() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut sockets = [Client::new(&running).socket(&seat).await, Client::new(&running).socket(&seat).await];
    for ws in &mut sockets {
        ws.next_of("snapshot").await;
    }
    for id in 1..=60u64 {
        let ws = &mut sockets[usize::from(id % 2 == 0)];
        ws.send(&json!({ "type": "command", "id": id, "command": { "type": "skipTurn" } })).await;
    }
    let mut codes = Vec::new();
    for ws in &mut sockets {
        for _ in 0..30 {
            codes.push(ws.next_of("rejected").await["reason"]["code"].as_str().unwrap().to_owned());
        }
    }
    assert!(codes.iter().any(|code| code == "rate-limited"), "60 commands in well under a second all went through: {codes:?}");
    assert!(codes.iter().filter(|code| *code != "rate-limited").count() >= 40, "the burst allowance was not honoured");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_seat_that_left_can_no_longer_prove_its_credentials() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let _host = Client::new(&running).join("Host").await;
    let guest = Client::new(&running).join("Guest").await;
    let mut ws = Client::new(&running).socket(&guest).await;
    ws.next_of("snapshot").await;
    ws.send(&json!({ "type": "command", "id": 1, "command": { "type": "leave" } })).await;
    assert_eq!(ws.next_of("closed").await["reason"], "removed");
    let url = format!("http://127.0.0.1:{}/v1/campaigns/{}/battle/ticket", running.port, running.ready.match_id);
    let ticket = reqwest::Client::new().post(url).json(&json!({ "playerID": guest.0, "credentials": guest.1 })).send().await.unwrap();
    assert_eq!(ticket.status().as_u16(), 401, "the left seat's token still verifies");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn battle_tickets_need_valid_seat_credentials_and_a_running_battle() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let url = format!("http://127.0.0.1:{}/v1/campaigns/{}/battle/ticket", running.port, running.ready.match_id);
    let client = reqwest::Client::new();
    let wrong = client.post(&url).json(&json!({ "playerID": seat.0, "credentials": "nope" })).send().await.unwrap();
    assert_eq!(wrong.status().as_u16(), 401);
    let other = client.post(&url).json(&json!({ "playerID": "999", "credentials": seat.1 })).send().await.unwrap();
    assert_eq!(other.status().as_u16(), 401);
    let idle = client.post(&url).json(&json!({ "playerID": seat.0, "credentials": seat.1 })).send().await.unwrap();
    assert_eq!(idle.status().as_u16(), 404);
    let garbage = client.post(&url).body("not json").send().await.unwrap();
    assert_eq!(garbage.status().as_u16(), 400);
    running.shutdown.send_replace(true);
}

#[test]
fn secrets_travel_only_over_tls_or_from_this_machine() {
    let peer = |addr: &str, tls: bool| Peer { addr: addr.parse::<SocketAddr>().unwrap(), tls };
    assert!(peer("127.0.0.1:1", false).may_send_secrets());
    assert!(peer("[::1]:1", false).may_send_secrets());
    assert!(peer("[::ffff:127.0.0.1]:1", false).may_send_secrets());
    assert!(!peer("10.0.0.5:1", false).may_send_secrets());
    assert!(!peer("[::ffff:10.0.0.5]:1", false).may_send_secrets());
    assert!(peer("10.0.0.5:1", true).may_send_secrets());
}

/// What a slow fake shell saw, in order.
#[derive(Default)]
struct Log(Vec<&'static str>);

/// The token the slow fake shell expects.
const SHELL_TOKEN: &str = "slow-shell-token";

/// True when the request carries [`SHELL_TOKEN`].
fn has_shell_token(headers: &axum::http::HeaderMap) -> bool {
    headers.get(axum::http::header::AUTHORIZATION).and_then(|value| value.to_str().ok()) == Some(&format!("Bearer {SHELL_TOKEN}"))
}

/// A fake shell whose start takes 400 ms; returns its URL and log. Calls without the token are logged
/// as refused.
async fn slow_shell() -> (String, Arc<Mutex<Log>>) {
    let log = Arc::new(Mutex::new(Log::default()));
    let app = Router::new()
        .route(
            "/battle/start",
            post(|State(log): State<Arc<Mutex<Log>>>, headers: axum::http::HeaderMap| async move {
                if !has_shell_token(&headers) {
                    log.lock().unwrap().0.push("refused");
                    return Json(json!({ "error": "Unauthorized" }));
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
                log.lock().unwrap().0.push("started");
                Json(json!({ "serverId": "srv-1" }))
            }),
        )
        .route(
            "/battle/stop",
            post(|State(log): State<Arc<Mutex<Log>>>, headers: axum::http::HeaderMap| async move {
                let entry = if has_shell_token(&headers) { "stopped" } else { "refused" };
                log.lock().unwrap().0.push(entry);
                Json(json!({}))
            }),
        )
        .with_state(Arc::clone(&log));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, log)
}

/// The shell queue for `url`, staging into `dir/plugin`.
fn queue(url: &str, dir: &Path) -> ShellQueue {
    ShellQueue::spawn(Shell::new(Some(url), Some(Secret::new(SHELL_TOKEN)), 30).unwrap(), Staging::new(None, dir.join("plugin"))).0
}

/// A campaign whose side `a` ship has jumped into `b`'s capital.
fn in_battle() -> Driver {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    assert_eq!(driver.phase(), PhaseName::Battle);
    driver
}

#[tokio::test]
async fn a_server_that_finishes_starting_after_its_battle_ended_is_stopped() {
    let (url, log) = slow_shell().await;
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::offline(BattleHost::Shell(queue(&url, dir.path())));
    let mut driver = in_battle();
    harness.battles.reconcile(&driver.campaign, 0);
    harness.battles.launch(&driver.campaign, &support::content());
    tokio::time::sleep(Duration::from_millis(50)).await;
    driver.report(Side::A).unwrap();
    harness.battles.reconcile(&driver.campaign, 0);
    let late = harness.next_launch().await;
    assert_eq!(harness.battles.launched(late), None, "a late launch result is not applied to the campaign");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let events = log.lock().unwrap().0.clone();
    let started = events.iter().position(|event| *event == "started").expect("the shell started a server");
    assert!(events[started..].contains(&"stopped"), "the server started after its battle ended keeps running: {events:?}");
    assert!(!dir.path().join("plugin/server/gc-config.lua").exists(), "the ended battle's secret stays on disk");
}

#[tokio::test]
async fn a_battle_launched_while_an_ended_one_still_starts_keeps_its_server_and_config() {
    let (url, log) = slow_shell().await;
    let dir = tempfile::tempdir().unwrap();
    let shell = queue(&url, dir.path());
    let mut first = Harness::offline(BattleHost::Shell(shell.clone()));
    let mut second = Harness::offline(BattleHost::Shell(shell));
    let (mut one, two) = (in_battle(), in_battle());
    first.battles.reconcile(&one.campaign, 0);
    first.battles.launch(&one.campaign, &support::content());
    tokio::time::sleep(Duration::from_millis(50)).await;
    one.report(Side::A).unwrap();
    first.battles.reconcile(&one.campaign, 0);
    second.battles.reconcile(&two.campaign, 0);
    second.battles.launch(&two.campaign, &support::content());

    let late = first.next_launch().await;
    assert_eq!(first.battles.launched(late), None);
    let ready = second.next_launch().await;
    assert!(matches!(second.battles.launched(ready), Some(Command::SetBattleHost(HostStatus::Ready { .. }))));
    tokio::time::sleep(Duration::from_millis(200)).await;
    let events = log.lock().unwrap().0.clone();
    assert_eq!(events.last(), Some(&"started"), "the first battle's cleanup stopped the second battle's server: {events:?}");
    let lua =
        std::fs::read_to_string(dir.path().join("plugin/server/gc-config.lua")).expect("the second battle's config was deleted");
    assert!(lua.contains(&second.battles.armed().unwrap().secret), "the config on disk is not the second battle's");
}

#[tokio::test]
async fn while_one_campaigns_battle_server_runs_another_campaigns_launch_does_not_replace_it() {
    let (url, log) = slow_shell().await;
    let dir = tempfile::tempdir().unwrap();
    let shell = queue(&url, dir.path());
    let mut first = Harness::offline(BattleHost::Shell(shell.clone()));
    let mut second = Harness::offline(BattleHost::Shell(shell));
    let (one, two) = (in_battle(), in_battle());
    first.battles.reconcile(&one.campaign, 0);
    first.battles.launch(&one.campaign, &support::content());
    let ready = first.next_launch().await;
    assert!(matches!(first.battles.launched(ready), Some(Command::SetBattleHost(HostStatus::Ready { .. }))), "arrange: the first battle did not start");

    second.battles.reconcile(&two.campaign, 0);
    second.battles.launch(&two.campaign, &support::content());
    tokio::time::sleep(Duration::from_millis(900)).await;

    let events = log.lock().unwrap().0.clone();
    assert_eq!(events, ["started"], "another campaign's launch replaced the server behind the first campaign's ticket: {events:?}");
    assert!(first.battles.ticket().is_some(), "the first campaign lost its ticket");
}

#[test]
fn unfinished_logins_started_by_someone_else_never_lock_the_host_out() {
    use base64::Engine as _;
    use gc_server::auth::{HostAuth, Suite};
    let dir = tempfile::tempdir().unwrap();
    let config: gc_server::config::AuthConfig = serde_json::from_value(json!({ "bootstrapToken": "0123456789abcdef" })).unwrap();
    let mut auth = HostAuth::open(dir.path(), &config).unwrap();
    let request = || {
        let start = opaque_ke::ClientLogin::<Suite>::start(&mut rand_core06::OsRng, b"guess").unwrap();
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(start.message.serialize())
    };
    let now = std::time::Instant::now();
    for _ in 0..32 {
        let _ = auth.login_start("mallory", &request(), now);
    }
    assert!(auth.login_start("host", &request(), now).is_ok(), "32 abandoned logins by another user lock the host out for a minute");
}

#[tokio::test]
async fn a_connection_that_never_sends_a_byte_is_closed_by_the_header_timeout() {
    use tokio::io::AsyncReadExt as _;
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let mut silent = tokio::net::TcpStream::connect(("127.0.0.1", running.port)).await.unwrap();
    let mut buffer = [0u8; 1];
    let closed = tokio::time::timeout(Duration::from_secs(15), silent.read(&mut buffer)).await;
    assert!(matches!(closed, Ok(Ok(0) | Err(_))), "a silent connection holds one of the 512 accept slots forever");
    running.shutdown.send_replace(true);
}

/// Opens a connection from `source` and starts a ticket request whose 1000-byte body never finishes.
async fn slow_body(running: &Running, source: std::net::Ipv4Addr) -> tokio::net::TcpStream {
    use tokio::io::AsyncWriteExt as _;
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind((source, 0).into()).unwrap();
    let mut stream = socket.connect(([127, 0, 0, 1], running.port).into()).await.unwrap();
    let head = format!(
        "POST /v1/campaigns/{}/battle/ticket HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{{",
        running.ready.match_id
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream
}

/// Reads until the server closes the connection; `None` when it stays open past `within`.
async fn read_until_closed(stream: &mut tokio::net::tcp::OwnedReadHalf, within: Duration) -> Option<String> {
    use tokio::io::AsyncReadExt as _;
    let mut seen = Vec::new();
    let closed = tokio::time::timeout(within, async {
        let mut buffer = [0u8; 512];
        while let Ok(read) = stream.read(&mut buffer).await {
            if read == 0 {
                break;
            }
            seen.extend_from_slice(&buffer[..read]);
        }
    })
    .await;
    closed.ok().map(|()| String::from_utf8_lossy(&seen).into_owned())
}

#[tokio::test]
async fn a_body_trickled_a_byte_at_a_time_is_cut_off_within_the_request_limit() {
    use tokio::io::AsyncWriteExt as _;
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let (mut reader, mut writer) = slow_body(&running, std::net::Ipv4Addr::LOCALHOST).await.into_split();
    let trickle = tokio::spawn(async move {
        while writer.write_all(b" ").await.is_ok() {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
    let response = read_until_closed(&mut reader, Duration::from_secs(15)).await;
    trickle.abort();
    let response = response.expect("a trickled body held its connection past the request limit");
    assert!(response.starts_with("HTTP/1.1 408"), "a cut-off request is answered 408: {response:?}");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn an_address_over_its_rate_limit_is_refused_before_it_sends_a_body() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let url = format!("http://127.0.0.1:{}/v1/campaigns/{}/battle/ticket", running.port, running.ready.match_id);
    for _ in 0..60 {
        reqwest::Client::new().post(&url).json(&json!({ "playerID": "0", "credentials": "x" })).send().await.unwrap();
    }
    let (mut reader, _writer) = slow_body(&running, std::net::Ipv4Addr::LOCALHOST).await.into_split();
    let response = read_until_closed(&mut reader, Duration::from_secs(2)).await.expect("the refusal waited for the body");
    assert!(response.starts_with("HTTP/1.1 429"), "{response:?}");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn an_address_holding_its_share_of_slow_bodies_does_not_lock_out_other_addresses() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let attacker = std::net::Ipv4Addr::new(127, 0, 0, 2);
    let mut held = Vec::new();
    for _ in 0..16 {
        held.push(slow_body(&running, attacker).await);
    }
    let (mut refused, _writer) = slow_body(&running, attacker).await.into_split();
    assert!(read_until_closed(&mut refused, Duration::from_secs(2)).await.is_some(), "one address held more than its share");
    let seat = Client::new(&running).join("Honest").await;
    assert!(!seat.1.is_empty(), "another address could not join");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_command_that_does_not_parse_is_rejected_and_the_socket_stays_open() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut ws = Client::new(&running).socket(&seat).await;
    ws.next_of("snapshot").await;
    ws.send(&json!({ "type": "command", "id": 7, "command": { "type": "buyShip" } })).await;
    let rejected = ws.next_of("rejected").await;
    assert_eq!((rejected["id"].clone(), rejected["reason"]["code"].clone()), (json!(7), json!("unreadable")));
    ws.send(&json!({ "type": "ping", "sent": 1 })).await;
    ws.next_of("pong").await;
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_frame_that_is_not_json_closes_the_socket_with_a_reason() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let seat = Client::new(&running).join("A").await;
    let mut ws = Client::new(&running).socket(&seat).await;
    ws.next_of("snapshot").await;
    assert!(ws.send_text("not json".to_owned()).await, "arrange: the socket closed early");
    assert_eq!(ws.next_of("closed").await["reason"], "bad_message");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_saved_battle_server_status_does_not_survive_a_local_reload() {
    use gc_server::seats::Seats;
    use gc_server::store::{CampaignDir, SCHEMA_VERSION, Save, write_json};
    let data = tempfile::tempdir().unwrap();
    let mut driver = in_battle();
    driver.system(Command::SetBattleHost(HostStatus::Ready { server_id: "gone".to_owned() })).unwrap();
    let mut seats = Seats::default();
    let (player, token) = seats.issue();
    let save = Save { schema_version: SCHEMA_VERSION, version: 1, campaign: driver.campaign.clone(), seats };
    write_json(&CampaignDir::new(data.path(), "restarted").state(), &save).unwrap();
    let running = start(data.path(), json!({})).await;
    let mut ws = Client::new(&running).socket(&(player.to_string(), token)).await;
    let snapshot = ws.next_of("snapshot").await;
    assert_eq!(snapshot["view"]["battle"]["kind"], "failed", "a loaded battle waits for the host to start it again");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_loaded_local_campaign_is_no_longer_ended_and_its_turn_waits_with_full_time() {
    use gc_server::seats::Seats;
    use gc_server::store::{CampaignDir, SCHEMA_VERSION, Save, write_json};
    let data = tempfile::tempdir().unwrap();
    let mut driver = Driver::started(&Options::default());
    driver.advance(59_000);
    driver.system(Command::EndByHost { name: None }).unwrap();
    let mut seats = Seats::default();
    let (player, token) = seats.issue();
    let save = Save { schema_version: SCHEMA_VERSION, version: 1, campaign: driver.campaign.clone(), seats };
    write_json(&CampaignDir::new(data.path(), "loaded").state(), &save).unwrap();
    let running = start(data.path(), json!({})).await;
    let mut ws = Client::new(&running).socket(&(player.to_string(), token)).await;
    let view = ws.next_of("snapshot").await["view"].clone();
    assert!(view["ended"].is_null(), "a loaded campaign still refuses every command: {}", view["ended"]);
    let clock = &view["clock"];
    assert!(clock["deadline"].is_null(), "the loaded turn runs before the host continues: {clock}");
    assert_eq!(clock["pausedRemainingMs"], json!(180_000), "the loaded turn lost the time it had used: {clock}");
    running.shutdown.send_replace(true);
}
