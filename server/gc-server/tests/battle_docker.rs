//! The dedicated battle host against a fake Docker engine: container spec, readiness, link dial, teardown.

mod battle_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use battle_support::Harness;
use futures_util::future::BoxFuture;
use gc_content::Side;
use gc_domain::{Command, HostStatus, PhaseName};
use gc_server::battle::{BattleHost, ContainerSpec, DockerEngine, DockerPort, DockerSettings, ShellQueue, Staging};
use gc_server::config::{Env, KyberConfig};
use gc_server::ingest::{self, Ingest};
use serde_json::json;
use support::{Driver, Options};
use tokio::io::AsyncBufReadExt as _;
use tokio::sync::mpsc;

/// What the fake engine saw.
#[derive(Default)]
struct Seen {
    ran: Vec<ContainerSpec>,
    removed: Vec<String>,
}

/// A Docker engine that "runs" a container whose log announces server `kyber-42`.
#[derive(Debug)]
struct FakeDocker {
    seen: Arc<Mutex<Seen>>,
}

impl std::fmt::Debug for Seen {
    /// Hides the container env, which holds secrets.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Seen")
    }
}

impl DockerPort for FakeDocker {
    fn ping(&self) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }

    fn ensure_image<'a>(&'a self, _image: &'a str, _pull: bool) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }

    fn run(&self, spec: ContainerSpec) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move {
            self.seen.lock().unwrap().ran.push(spec);
            Ok("container-1".to_owned())
        })
    }

    fn logs(&self, _id: &str) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel(4);
        tx.try_send("[Server] Registered server successfully, id: kyber-42".to_owned()).unwrap();
        tokio::spawn(async move {
            let _keep_open = tx;
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        rx
    }

    fn remove<'a>(&'a self, id: &'a str, _stop_seconds: i32) -> BoxFuture<'a, ()> {
        Box::pin(async move { self.seen.lock().unwrap().removed.push(id.to_owned()) })
    }

    fn remove_labeled<'a>(&'a self, _key: &'a str, _value: &'a str, _stop_seconds: i32) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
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
async fn a_dedicated_battle_runs_a_container_dials_its_link_and_removes_it_on_teardown() {
    let dir = tempfile::tempdir().unwrap();
    let game = dir.path().join("game");
    std::fs::create_dir_all(&game).unwrap();
    let kyber: KyberConfig = serde_json::from_value(json!({ "enabled": true, "battlefrontDir": game })).unwrap();
    let env = Env::from([("KYBER_TOKEN", "tok-secret"), ("MAXIMA_CREDENTIALS", "persona:pw-secret")]);
    let settings = DockerSettings::from_config(&kyber, &env).unwrap();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let engine = DockerEngine::new(Arc::new(FakeDocker { seen: Arc::clone(&seen) }), settings);
    let (queue, _task) = ShellQueue::spawn_docker(engine, Staging::new(None, dir.path().join("plugin")));

    let ingest = Arc::new(Ingest::default());
    let port = ingest::serve(Arc::clone(&ingest)).await.unwrap();
    let mut harness = Harness::new(BattleHost::Docker(queue), Arc::clone(&ingest), port);
    let driver = campaign_in_battle();

    harness.battles.reconcile(&driver.campaign, 0);
    assert_eq!(harness.battles.launch(&driver.campaign, &support::content()), None);
    let launched = harness.next_launch().await;

    let spec = seen.lock().unwrap().ran[0].clone();
    let link_port = spec.publish.expect("the plugin link port is published");
    let plugin = tokio::net::TcpListener::bind(("127.0.0.1", link_port)).await.unwrap();
    let ready = harness.battles.launched(launched).unwrap();
    assert_eq!(ready, Command::SetBattleHost(HostStatus::Ready { server_id: "kyber-42".to_owned() }));

    let ticket = harness.battles.ticket().unwrap().clone();
    assert!(spec.env.contains(&format!("KYBER_SERVER_PASSWORD={}", ticket.password)));
    assert!(spec.env.contains(&"KYBER_TOKEN=tok-secret".to_owned()));
    let lua = std::fs::read_to_string(dir.path().join("plugin/server/gc-config.lua")).unwrap();
    assert!(lua.contains("listen") && lua.contains(&link_port.to_string()), "the plugin listens on the published port");

    let (stream, _) = tokio::time::timeout(Duration::from_secs(10), plugin.accept()).await.expect("the master dials the plugin").unwrap();
    let mut hello = String::new();
    tokio::io::BufReader::new(stream).read_line(&mut hello).await.unwrap();
    let armed = harness.battles.armed().unwrap().clone();
    assert!(hello.contains(&armed.match_key), "the dial opens with the match key: {hello}");

    harness.battles.teardown();
    tokio::time::timeout(Duration::from_secs(5), async {
        while seen.lock().unwrap().removed.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the container is removed");
    assert_eq!(seen.lock().unwrap().removed, ["container-1"]);
}

#[test]
fn the_settings_name_what_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    let kyber: KyberConfig = serde_json::from_value(json!({ "enabled": true })).unwrap();
    let err = DockerSettings::from_config(&kyber, &Env::from([])).unwrap_err();
    assert!(err.contains("battlefrontDir"), "{err}");
    let kyber: KyberConfig = serde_json::from_value(json!({ "enabled": true, "battlefrontDir": dir.path() })).unwrap();
    let err = DockerSettings::from_config(&kyber, &Env::from([("MAXIMA_CREDENTIALS", "a:b")])).unwrap_err();
    assert!(err.contains("KYBER_TOKEN"), "{err}");
    let err = DockerSettings::from_config(&kyber, &Env::from([("KYBER_TOKEN", "t")])).unwrap_err();
    assert!(err.contains("MAXIMA_CREDENTIALS"), "{err}");
}
