//! Host login under attack from another address: lockouts and pending logins belong to the address that caused them.

mod server_support;

use std::net::{IpAddr, Ipv4Addr};

use serde_json::json;
use server_support::{Client, PASSWORD, start};

/// A second loopback address that stands in for a stranger's machine.
const STRANGER: IpAddr = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2));

#[tokio::test]
async fn login_failures_from_another_address_do_not_lock_the_host_out() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    client.register().await;
    let stranger = Client::from_address(&running, STRANGER);
    let (status, body) = stranger.login_with_bad_proof(&host).await;
    assert_eq!(status, 401, "arrange: the stranger's bad proof was not refused: {body}");

    let (status, body) = client.login(&host, PASSWORD).await;

    assert_eq!(status, 200, "a stranger's failed login locked the real host out: {body}");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn login_starts_from_another_address_do_not_evict_the_hosts_pending_login() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    client.register().await;
    let started = client.login_start(PASSWORD).await.unwrap();
    let stranger = Client::from_address(&running, STRANGER);
    for _ in 0..4 {
        stranger.login_start(b"a guess").await.unwrap();
    }

    let (status, body) = client.login_finish(started, &host).await;

    assert_eq!(status, 200, "four login starts by a stranger evicted the host's pending login: {body}");
    running.shutdown.send_replace(true);
}
