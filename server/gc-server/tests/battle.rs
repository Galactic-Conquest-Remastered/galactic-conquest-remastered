//! The battle reconciler against a fake desktop shell: staging, launch, ticket, plugin events, teardown.

mod battle_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use battle_support::Harness;
use gc_content::Side;
use gc_domain::{Command, HostStatus, PhaseName};
use gc_server::battle::{BattleHost, Shell, ShellQueue, Staging};
use gc_server::config::Secret;
use gc_server::inbox::Request;
use gc_server::ingest::{self, Ingest, SECRET_HEADER};
use serde_json::{Value, json};
use support::{Driver, Options};

/// The token the fake shell expects.
const SHELL_TOKEN: &str = "shell-token-for-tests";

/// What the fake shell was asked.
#[derive(Default)]
struct Calls {
    started: Option<Value>,
    stopped: u32,
}

/// The fake shell's call log and the token it requires.
#[derive(Clone)]
struct FakeShell {
    calls: Arc<Mutex<Calls>>,
    token: &'static str,
}

impl FakeShell {
    /// True when the request carries this shell's bearer token.
    fn admits(&self, headers: &HeaderMap) -> bool {
        headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()) == Some(&format!("Bearer {}", self.token))
    }
}

/// The 401 the real shell answers a call without its token.
fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Unauthorized" }))).into_response()
}

/// Starts a fake shell that requires `token` and hosts every battle on server `srv-1`; returns its URL
/// and call log.
async fn fake_shell(token: &'static str) -> (String, Arc<Mutex<Calls>>) {
    fake_shell_replying(token, json!({ "serverId": "srv-1" })).await
}

/// Starts a fake shell that requires `token` and answers every start with `reply`; returns its URL and call log.
async fn fake_shell_replying(token: &'static str, reply: Value) -> (String, Arc<Mutex<Calls>>) {
    let shell = FakeShell { calls: Arc::new(Mutex::new(Calls::default())), token };
    let calls = Arc::clone(&shell.calls);
    let app = Router::new()
        .route(
            "/battle/start",
            post(move |State(shell): State<FakeShell>, headers: HeaderMap, Json(body): Json<Value>| async move {
                if !shell.admits(&headers) {
                    return unauthorized();
                }
                shell.calls.lock().unwrap().started = Some(body);
                Json(reply).into_response()
            }),
        )
        .route(
            "/battle/stop",
            post(|State(shell): State<FakeShell>, headers: HeaderMap| async move {
                if !shell.admits(&headers) {
                    return unauthorized();
                }
                shell.calls.lock().unwrap().stopped += 1;
                Json(json!({})).into_response()
            }),
        )
        .with_state(shell);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, calls)
}

/// A shell host for `url` that sends [`SHELL_TOKEN`] and stages into `dir/plugin`.
fn shell_host(url: &str, ready_timeout_seconds: u64, dir: &Path) -> BattleHost {
    let shell = Shell::new(Some(url), Some(Secret::new(SHELL_TOKEN)), ready_timeout_seconds).unwrap();
    let (queue, _task) = ShellQueue::spawn(shell, Staging::new(None, dir.join("plugin")));
    BattleHost::Shell(queue)
}

/// A campaign whose side `a` ship has jumped into `b`'s capital: an orbit battle waits for a server.
fn campaign_in_battle() -> Driver {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    assert_eq!(driver.phase(), PhaseName::Battle);
    driver
}

#[tokio::test]
async fn a_battle_is_staged_launched_ticketed_reported_and_torn_down() {
    let (url, calls) = fake_shell(SHELL_TOKEN).await;
    let ingest = Arc::new(Ingest::default());
    let port = ingest::serve(Arc::clone(&ingest)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::new(shell_host(&url, 30, dir.path()), Arc::clone(&ingest), port);
    let mut driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    assert!(harness.battles.wake().is_some(), "the battle waits for playback, here none");
    assert_eq!(harness.battles.launch(&driver.campaign, &support::content()), None, "the shell answers later");
    let launched = harness.next_launch().await;
    let ready = harness.battles.launched(launched).unwrap();
    assert_eq!(ready, Command::SetBattleHost(HostStatus::Ready { server_id: "srv-1".to_owned() }));

    let started = calls.lock().unwrap().started.clone().unwrap();
    let ticket = harness.battles.ticket().unwrap().clone();
    assert_eq!(started["password"], ticket.password.as_str(), "players get the password the server was started with");
    assert_eq!(started["pluginDir"], dir.path().join("plugin").display().to_string());
    let armed = harness.battles.armed().unwrap().clone();
    let lua = std::fs::read_to_string(dir.path().join("plugin/server/gc-config.lua")).unwrap();
    assert!(lua.contains(&armed.secret) && lua.contains(&armed.match_key) && lua.contains(&format!("{port}")));

    let event = json!({ "kind": "match-end", "matchKey": armed.match_key, "winnerTeam": 1, "players": [] });
    let http = reqwest::Client::new();
    let endpoint = format!("http://127.0.0.1:{port}/gc/kyber/event");
    let forged = http.post(&endpoint).header(SECRET_HEADER, "forged").json(&event).send().await.unwrap();
    assert_eq!(forged.status().as_u16(), 401);
    let unsigned = http.post(&endpoint).json(&event).send().await.unwrap();
    assert_eq!(unsigned.status().as_u16(), 401);
    let signed = http.post(&endpoint).header(SECRET_HEADER, &armed.secret).json(&event).send().await.unwrap();
    assert_eq!(signed.status().as_u16(), 204);
    let Some(Request::PluginEvent { event: received }) = harness.requests.recv().await else { panic!("no plugin event") };
    assert_eq!(received.match_key, armed.match_key);

    driver.system(ready).unwrap();
    driver.report(Side::A).unwrap();
    harness.battles.reconcile(&driver.campaign, 0);
    assert!(harness.battles.ticket().is_none() && harness.battles.armed().is_none());
    let after = http.post(&endpoint).header(SECRET_HEADER, &armed.secret).json(&event).send().await.unwrap();
    assert_eq!(after.status().as_u16(), 401, "a finished battle's secret no longer works");
    for _ in 0..50 {
        if calls.lock().unwrap().stopped == 1 && !dir.path().join("plugin/server/gc-config.lua").exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the server was not stopped or the secret file was not deleted");
}

#[tokio::test]
async fn a_reused_server_hands_joiners_the_password_it_kept() {
    let (url, _calls) = fake_shell_replying(SHELL_TOKEN, json!({ "serverId": "srv-1", "password": "kept-password" })).await;
    let ingest = Arc::new(Ingest::default());
    let port = ingest::serve(Arc::clone(&ingest)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::new(shell_host(&url, 30, dir.path()), Arc::clone(&ingest), port);
    let driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    assert_eq!(harness.battles.launch(&driver.campaign, &support::content()), None);
    let launched = harness.next_launch().await;
    assert!(harness.battles.launched(launched).is_some());
    assert_eq!(harness.battles.ticket().unwrap().password, "kept-password");
}

#[tokio::test]
async fn a_shell_that_refuses_the_token_fails_the_launch() {
    let (url, calls) = fake_shell("another-session-token").await;
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::offline(shell_host(&url, 30, dir.path()));
    let driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    harness.battles.launch(&driver.campaign, &support::content());
    let launched = harness.next_launch().await;
    let failed = harness.battles.launched(launched).unwrap();

    assert!(matches!(&failed, Command::SetBattleHost(HostStatus::Failed { message }) if message == "Unauthorized"), "{failed:?}");
    assert!(calls.lock().unwrap().started.is_none(), "the shell started a server for a caller without its token");
}

#[tokio::test]
async fn an_unreachable_shell_fails_the_launch_and_a_retry_launches_again() {
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::offline(shell_host("http://127.0.0.1:9", 1, dir.path()));
    let mut driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    harness.battles.launch(&driver.campaign, &support::content());
    let launched = harness.next_launch().await;
    let failed = harness.battles.launched(launched).unwrap();
    assert!(matches!(&failed, Command::SetBattleHost(HostStatus::Failed { message }) if message.contains("unavailable")));
    driver.system(failed).unwrap();
    harness.battles.reconcile(&driver.campaign, 0);
    assert!(harness.battles.wake().is_none(), "a failed launch waits for the host");

    driver.system(Command::SetBattleHost(HostStatus::Starting)).unwrap();
    harness.battles.reconcile(&driver.campaign, 10_000);
    assert!(harness.battles.wake().is_some_and(|at| at <= tokio::time::Instant::now()), "a retry launches at once");
}

#[tokio::test]
async fn retrying_a_live_battle_stops_the_old_server_and_launches_a_fresh_one() {
    let (url, calls) = fake_shell(SHELL_TOKEN).await;
    let ingest = Arc::new(Ingest::default());
    let port = ingest::serve(Arc::clone(&ingest)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut harness = Harness::new(shell_host(&url, 30, dir.path()), Arc::clone(&ingest), port);
    let mut driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    assert_eq!(harness.battles.launch(&driver.campaign, &support::content()), None);
    let first = harness.next_launch().await;
    let ready = harness.battles.launched(first).unwrap();
    driver.system(ready).unwrap();
    let old_ticket = harness.battles.ticket().unwrap().clone();

    driver.system(Command::SetBattleHost(HostStatus::Starting)).unwrap();
    harness.battles.reconcile(&driver.campaign, 10_000);
    assert!(harness.battles.wake().is_some_and(|at| at <= tokio::time::Instant::now()), "a live retry launches at once");
    assert_eq!(harness.battles.launch(&driver.campaign, &support::content()), None);
    let second = harness.next_launch().await;
    let restarted = harness.battles.launched(second).unwrap();
    assert_eq!(restarted, Command::SetBattleHost(HostStatus::Ready { server_id: "srv-1".to_owned() }));
    assert_ne!(harness.battles.ticket().unwrap().password, old_ticket.password);
    assert_eq!(calls.lock().unwrap().stopped, 1, "restarting stopped the previous server first");
}

#[tokio::test]
async fn debug_skip_resolves_without_a_server() {
    let mut harness = Harness::offline(BattleHost::Manual);
    let mut driver = Driver::started(&Options { settings: json!({ "debugSkipBattles": true }), ..Options::default() });
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    assert_eq!(driver.phase(), PhaseName::Planning, "a skipped battle settles in the arrival's own step");
    assert_eq!(driver.campaign.stats().history().last().map(|record| record.winner), Some(Side::A), "the host's side wins it");
    harness.battles.reconcile(&driver.campaign, 0);
    assert!(harness.battles.wake().is_none(), "no battle is left to launch");
}
