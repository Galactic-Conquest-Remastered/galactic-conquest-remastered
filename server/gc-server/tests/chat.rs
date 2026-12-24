//! Campaign chat: team history after a side switch, and the log's size while the campaign runs.

mod server_support;

use gc_domain::{Millis, PlayerId};
use gc_protocol::ChatChannel;
use gc_server::chat::{Chat, Origin, Said};
use serde_json::{Value, json};
use server_support::{Client, start};

/// Lines the chat log is cut back from when it loads (`TRIM_AT` in `chat/log.rs`); a running log should
/// stay within it too.
const TRIM_AT: usize = 5_000;

/// The texts of a `chat` frame's lines.
fn texts(frame: &Value) -> Vec<String> {
    frame["lines"].as_array().unwrap().iter().map(|line| line["text"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn after_a_side_switch_team_history_holds_only_lines_from_after_the_switch() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let (leia, vader, han) = (client.join("Leia").await, client.join("Vader").await, client.join("Han").await);
    let (mut leia_ws, mut vader_ws, mut han_ws) = (client.socket(&leia).await, client.socket(&vader).await, client.socket(&han).await);
    for (ws, side) in [(&mut leia_ws, "a"), (&mut vader_ws, "b"), (&mut han_ws, "a")] {
        ws.command(1, json!({ "type": "switchSide", "side": side })).await;
        assert_eq!(ws.until_reply(1).await.last().unwrap()["type"], "ack", "arrange: side pick refused");
    }
    vader_ws.say("team", "before han switched").await;
    vader_ws.next_of("chat").await;
    han_ws.command(2, json!({ "type": "switchSide", "side": "b" })).await;
    assert_eq!(han_ws.until_reply(2).await.last().unwrap()["type"], "ack", "arrange: Han's switch was refused");
    vader_ws.say("team", "after han switched").await;
    vader_ws.next_of("chat").await;

    let history = texts(&client.socket(&han).await.next_of("chat").await);

    assert_eq!(history, ["after han switched"], "a switched seat's history shows its new side's older team chat");
    running.shutdown.send_replace(true);
}

#[tokio::test]
async fn the_chat_log_is_trimmed_while_the_campaign_runs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("chat.jsonl");
    let mut chat = Chat::open(path.clone()).unwrap();
    for n in 0..TRIM_AT + 1_000 {
        let said = Said { player: Some(PlayerId::new(1)), name: "Leia".into(), side: None, channel: ChatChannel::All, text: format!("line {n}"), origin: Origin::Map };
        chat.post(&said, Millis::new(u64::try_from(n).unwrap())).unwrap();
    }
    chat.finish().await;

    let lines = std::fs::read_to_string(&path).unwrap().lines().count();

    assert!(lines <= TRIM_AT, "the chat log grew to {lines} lines while running; it is only trimmed at load");
}
