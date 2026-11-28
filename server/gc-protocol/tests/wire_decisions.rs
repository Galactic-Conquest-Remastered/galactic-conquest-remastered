//! Locked wire decisions: the welcome frame names the protocol version, and candidacy withdraw is gone.

use gc_domain::PlayerId;
use gc_protocol::{ClientMsg, ServerMsg};
use serde_json::json;

#[test]
fn the_welcome_frame_carries_a_numeric_protocol_version() {
    let welcome = serde_json::to_value(ServerMsg::welcome(PlayerId::new(1))).unwrap();

    assert!(welcome["protocolVersion"].is_u64(), "welcome has no protocol version, so a mismatched client cannot tell: {welcome}");
}

#[test]
fn a_withdraw_candidacy_command_no_longer_parses() {
    let frame = json!({ "type": "command", "id": 1, "command": { "type": "withdraw" } });

    let parsed = serde_json::from_value::<ClientMsg>(frame);

    assert!(parsed.is_err(), "the removed withdraw-candidacy command still parses: {parsed:?}");
}
