//! Runs the real server on loopback: join, host login, WebSocket commands, rejections, and restart.

mod server_support;

use std::time::Duration;

use serde_json::{Value, json};
use server_support::{Client, start};

#[tokio::test]
async fn a_campaign_is_joined_hosted_started_and_survives_a_restart() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    assert!(!running.ready.host_registered);
    let line = serde_json::to_string(&running.ready).unwrap();
    assert!(!line.contains(server_support::TOKEN), "the ready line goes to log files, so it never carries the token");
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let guest = client.join("Guest").await;

    let (status, body) = client.register_and_login(&host).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["session"]["playerID"], host.0.as_str());

    let mut socket = client.socket(&host).await;
    assert_eq!(socket.next_of("welcome").await["playerId"], host.0.as_str());
    assert_eq!(socket.next_of("snapshot").await["view"]["phase"], "lobby");
    socket.command(1, json!({ "type": "start" })).await;
    assert_eq!(socket.next_of("ack").await["id"], 1);
    socket.command(2, json!({ "type": "start" })).await;
    assert_eq!(socket.next_of("rejected").await["id"], 2);

    let mut guest_socket = client.socket(&guest).await;
    let before = guest_socket.next_of("snapshot").await["view"].clone();
    assert_eq!(before["phase"], "planning");

    running.shutdown.send_replace(true);
    running.done.await.unwrap();

    let again = start(data.path(), json!({})).await;
    assert!(again.ready.host_registered, "registration closes after the host registers");
    assert_eq!(again.ready.match_id, client.campaign);
    let client = Client::new(&again);
    let mut socket = client.socket(&guest).await;
    let after = socket.next_of("snapshot").await["view"].clone();
    assert_eq!(after["phase"], "planning");
    assert_eq!(after["turn"], before["turn"], "the turn number survives the restart");
    assert_eq!(after["treasury"], before["treasury"], "credits survive the restart");
    assert_eq!(after["host"][0], host.0.as_str(), "the host binding survives the restart");
    again.shutdown.send_replace(true);
}

#[tokio::test]
async fn chat_reaches_its_readers_keeps_team_lines_on_their_side_and_survives_a_restart() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let (rebel, imperial) = (client.join("Leia").await, client.join("Vader").await);
    let (mut leia, mut vader) = (client.socket(&rebel).await, client.socket(&imperial).await);
    leia.command(1, json!({ "type": "switchSide", "side": "a" })).await;
    leia.next_of("ack").await;
    vader.command(1, json!({ "type": "switchSide", "side": "b" })).await;
    vader.next_of("ack").await;

    leia.say("all", "hello there").await;
    assert_eq!(vader.next_of("chat").await["lines"][0]["text"], "hello there");
    leia.say("team", "flank left").await;
    assert_eq!(leia.next_of("chat").await["lines"][0]["text"], "hello there");
    assert_eq!(leia.next_of("chat").await["lines"][0]["text"], "flank left");
    vader.say("all", "  ").await;
    assert_eq!(vader.next_of("chatRefused").await["reason"], "empty");
    vader.say("all", "never").await;
    assert_eq!(vader.next_of("chat").await["lines"][0]["text"], "never", "the team line never reached the other side");

    running.shutdown.send_replace(true);
    running.done.await.unwrap();
    let again = start(data.path(), json!({})).await;
    let mut vader = Client::new(&again).socket(&imperial).await;
    let history: Vec<Value> = vader.next_of("chat").await["lines"].as_array().unwrap().clone();
    let texts: Vec<&str> = history.iter().map(|line| line["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["hello there", "never"]);
    again.shutdown.send_replace(true);
}

#[tokio::test]
async fn bad_credentials_and_bad_passwords_are_refused() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "server": { "joinPassword": "letmein" } })).await;
    let client = Client::new(&running);
    let path = client.join_path();
    assert_eq!(client.post(&path, json!({ "name": "X" })).await.0, 403);
    assert_eq!(client.post(&path, json!({ "name": "X", "password": "nope" })).await.0, 403);
    let (status, seat) = client.post(&path, json!({ "name": "X", "password": "letmein" })).await;
    assert_eq!(status, 200);
    let seat = (seat["playerID"].as_str().unwrap().to_owned(), seat["credentials"].as_str().unwrap().to_owned());

    let mut socket = client.socket(&(seat.0.clone(), "wrong".to_owned())).await;
    assert_eq!(socket.next_of("closed").await["reason"], "unauthorized");

    let (status, body) = client.register_and_login(&(seat.0.clone(), "wrong".to_owned())).await;
    assert_eq!((status, body["error"]["code"].as_str()), (401, Some("invalid_login")));
    assert_eq!(client.login(&seat, b"hunter22").await.0, 429, "a failed seat check locks the host out briefly");
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    assert_eq!(client.login(&seat, b"wrong password").await.0, 401);
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    assert_eq!(client.login(&seat, b"hunter22").await.0, 200);

    let ticket = client.post(&format!("/v1/campaigns/{}/battle/ticket", client.campaign), json!({ "playerID": seat.0, "credentials": seat.1 })).await;
    assert_eq!(ticket.0, 404, "no battle is running");
    assert_eq!(client.post("/v1/campaigns/nope/join", json!({ "name": "X" })).await.0, 404);
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn the_desktop_webview_and_dev_server_origins_may_call_the_api() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let preflight = client
        .http
        .request(reqwest::Method::OPTIONS, format!("{}/v1/campaigns/{}/join", client.origin, client.campaign))
        .header("origin", "http://tauri.localhost")
        .header("access-control-request-method", "POST")
        .header("access-control-request-headers", "content-type")
        .send()
        .await
        .unwrap();
    assert!(preflight.status().is_success());
    assert_eq!(preflight.headers()["access-control-allow-origin"], "http://tauri.localhost", "the webview origin is not named, any page may read");
    let info = client.http.get(format!("{}/v1/health", client.origin)).header("origin", "http://localhost:1420").send().await.unwrap();
    assert_eq!(info.headers()["access-control-allow-origin"], "http://localhost:1420", "the dev server origin is not named, any page may read");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn a_request_from_a_web_page_of_another_origin_is_refused() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let join = client
        .http
        .post(format!("{}/v1/campaigns/{}/join", client.origin, client.campaign))
        .header("origin", "https://evil.example")
        .header("content-type", "text/plain")
        .body(json!({ "name": "Drive-by" }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(join.status().as_u16(), 403, "a page from another origin joined the campaign");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn an_app_on_another_version_is_turned_away_and_named_in_chat() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let friend = client.join("Friend").await;
    let mut socket = client.socket(&host).await;
    socket.next_of("welcome").await;

    let old = format!("/v1/campaigns/{}/join", client.campaign);
    let (status, body) = client.post(&old, json!({ "name": "Han" })).await;
    assert_eq!((status, &body["error"]["code"]), (409, &json!("client_outdated")));
    let line = socket.next_of("chat").await["lines"][0].clone();
    assert_eq!((&line["name"], &line["player"]), (&json!("Han"), &Value::Null));
    assert_eq!(line["text"], "tried to join, but their app is out of date");

    let newer = format!("{old}?protocol=99&release=9.9.9");
    let (status, body) = client.post(&newer, json!({ "name": "Luke" })).await;
    assert_eq!((status, &body["error"]["code"]), (409, &json!("host_outdated")));
    assert_eq!(socket.next_of("chat").await["lines"][0]["text"], "tried to join with a newer app (9.9.9). The host is out of date");

    // A seat from before the update gets only the welcome that says which protocol the server speaks.
    let mut returning = client.socket_as(&friend, "").await;
    assert_eq!(returning.next_of("welcome").await["protocolVersion"], gc_protocol::PROTOCOL_VERSION);
    assert_eq!(returning.next_within("snapshot", Duration::from_secs(2)).await, None);
    assert_eq!(socket.next_of("chat").await["lines"][0]["name"], "Friend");
    running.shutdown.send_replace(true);
}
