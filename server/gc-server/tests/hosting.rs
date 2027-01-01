//! How the process is hosted decides what a host may do, not what the save remembers.

mod server_support;

use std::time::Duration;

use serde_json::json;
use server_support::{Client, start, stop};

#[tokio::test]
async fn host_leave_on_a_dedicated_server_does_not_stop_the_process_even_for_a_locally_created_save() {
    let data = tempfile::tempdir().unwrap();
    let local = start(data.path(), json!({})).await;
    let client = Client::new(&local);
    let host = client.join("Host").await;
    assert_eq!(client.register_and_login(&host).await.0, 200, "arrange: host login failed");
    stop(local).await;
    let dedicated = start(data.path(), json!({ "hosting": { "mode": "dedicated" } })).await;
    let client = Client::new(&dedicated);

    let (status, _) = client.post(&format!("/v1/campaigns/{}/host/leave", client.campaign), json!({ "playerID": host.0, "credentials": host.1 })).await;
    tokio::time::sleep(Duration::from_millis(600)).await;

    let health = reqwest::get(format!("{}/v1/health", client.origin)).await;
    assert!(health.is_ok_and(|reply| reply.status().is_success()), "host/leave (answered {status}) stopped a dedicated server");
    dedicated.shutdown.send_replace(true);
}

#[tokio::test]
async fn the_server_does_not_hand_its_campaign_id_to_someone_without_it() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);

    let list = client.http.get(format!("{}/v1/campaigns", client.origin)).send().await.unwrap();

    assert_eq!(list.status().as_u16(), 404);
    assert!(!list.text().await.unwrap().contains(&client.campaign));
    stop(running).await;
}
