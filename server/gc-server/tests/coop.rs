//! A co-op campaign over the real server: two seats on one side, and the AI playing the other.

mod server_support;

use std::time::Duration;

use serde_json::{Value, json};
use server_support::{Client, start, stop};

/// How long the AI's turn and the humans' orders may take to resolve.
const RESOLVES_WITHIN: Duration = Duration::from_secs(10);

/// True once the first turn's planning is over.
fn resolved(frame: &Value) -> bool {
    frame["view"]["turn"] == 2 || frame["view"]["phase"] == "battle"
}

#[tokio::test]
async fn a_team_joins_one_side_and_the_ai_plays_the_other_once_the_team_is_ready() {
    let data = tempfile::tempdir().unwrap();
    let mods = json!([{ "name": "Test Mod", "version": "1.0" }]);
    let running = start(data.path(), json!({ "hosting": { "play": "coop" }, "campaign": { "mods": mods } })).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let friend = client.join("Friend").await;
    let (status, body) = client.register_and_login(&host).await;
    assert_eq!(status, 200, "{body}");
    let info: Value = client.http.get(format!("{}/v1/campaigns/{}/info", client.origin, client.campaign)).send().await.unwrap().json().await.unwrap();
    assert_eq!((&info["play"], &info["max"]), (&json!("coop"), &json!(4)), "a co-op team fills one side: {info}");

    let mut host_ws = client.socket(&host).await;
    let mut friend_ws = client.socket(&friend).await;
    let lobby = friend_ws.next_of("snapshot").await["view"].clone();
    assert_eq!(lobby["coopSide"], "a");
    assert!(lobby["players"].as_array().unwrap().iter().all(|row| row["side"] == "a"), "{}", lobby["players"]);

    // The campaign starts before anyone's mods are synced, so it waits and the AI holds its turn.
    host_ws.command(1, json!({ "type": "start" })).await;
    assert_eq!(host_ws.until_reply(1).await.last().unwrap()["type"], "ack");
    for (request, socket) in [(2, &mut host_ws), (3, &mut friend_ws)] {
        socket.command(request, json!({ "type": "reportModSync", "status": "synced", "synced": 1, "total": 1 })).await;
        assert_eq!(socket.until_reply(request).await.last().unwrap()["type"], "ack");
    }
    host_ws.command(4, json!({ "type": "confirmTurn" })).await;
    assert_eq!(host_ws.until_reply(4).await.last().unwrap()["type"], "ack");
    assert!(friend_ws.snapshot_where(RESOLVES_WITHIN, resolved).await.is_some(), "the AI never played its turn");
    stop(running).await;
}

/// What a restart must bring back from a view: everything about the campaign, not the clock or who is connected.
fn kept(view: &Value) -> Value {
    let mut fleets = view["fleets"].clone();
    for side in ["a", "b"] {
        // How many could vote counts who is connected right now.
        fleets[side].as_object_mut().unwrap().remove("holdVotes");
    }
    json!({
        "turn": view["turn"], "coopSide": view["coopSide"], "play": view["hosting"]["play"], "fleets": fleets,
        "treasury": view["treasury"], "planets": view["planets"],
        "sides": view["players"].as_array().unwrap().iter().map(|row| json!([row["name"], row["side"]])).collect::<Vec<_>>(),
    })
}

#[tokio::test]
async fn a_saved_co_op_campaign_comes_back_co_op_with_the_team_where_it_was() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "hosting": { "play": "coop" } })).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let friend = client.join("Friend").await;
    let (status, body) = client.register_and_login(&host).await;
    assert_eq!(status, 200, "{body}");
    let mut host_ws = client.socket(&host).await;
    let mut friend_ws = client.socket(&friend).await;
    host_ws.command(1, json!({ "type": "setCoopSide", "side": "b" })).await;
    assert_eq!(host_ws.until_reply(1).await.last().unwrap()["type"], "ack");
    host_ws.command(2, json!({ "type": "start" })).await;
    assert_eq!(host_ws.until_reply(2).await.last().unwrap()["type"], "ack");
    host_ws.command(3, json!({ "type": "confirmTurn" })).await;
    assert_eq!(host_ws.until_reply(3).await.last().unwrap()["type"], "ack");
    // The AI (side A here) plays each turn as it opens, so wait until it has played turn two before saving.
    let ai_played_turn_two = |frame: &Value| frame["view"]["turn"] == 2 && frame["view"]["fleets"]["a"]["done"] == true;
    let before = friend_ws.snapshot_where(RESOLVES_WITHIN, ai_played_turn_two).await.expect("the AI never played turn two");
    drop((host_ws, friend_ws));
    stop(running).await;

    // The save's mode wins over whatever the restarting app's config says.
    let running = start(data.path(), json!({ "hosting": { "play": "pvp" } })).await;
    let client = Client::new(&running);
    let info: Value = client.http.get(format!("{}/v1/campaigns/{}/info", client.origin, client.campaign)).send().await.unwrap().json().await.unwrap();
    assert_eq!((&info["play"], &info["max"]), (&json!("coop"), &json!(4)), "{info}");
    let _host_ws = client.socket(&host).await;
    let mut friend_ws = client.socket(&friend).await;
    let after = friend_ws.next_of("snapshot").await["view"].clone();
    assert_eq!(kept(&after), kept(&before["view"]));
    assert_eq!(after["coopSide"], "b");
    stop(running).await;
}
