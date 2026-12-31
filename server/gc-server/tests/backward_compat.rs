//! Campaigns saved by release 0.1.1 still load, keep their bot aim and AI income, and play on. The fixtures are real
//! saves written by the 0.1.1 server, with the seat credentials that rejoin them.

mod server_support;
#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::collections::{BTreeSet, VecDeque};
use std::path::Path;
use std::time::Duration;

use gc_battle::{Host, Keys, Link, plan};
use gc_content::{Content, PlanetId, Side};
use gc_domain::{Actor, Campaign, Command, Cx, Millis, Phase, Viewer};
use gc_protocol::PROTOCOL_VERSION;
use gc_server::store::CampaignDir;
use rand::SeedableRng as _;
use rand_chacha::ChaCha8Rng;
use serde_json::{Value, json};
use gc_server::server::Running;
use server_support::{Client, Seat, Socket, start, stop};

/// One saved 0.1.1 campaign and what it must keep.
struct Old {
    name: &'static str,
    /// The aim noise its 0.1.1 difficulty gave: padawan 4, knight 3, master 2.
    bot_aim: u32,
    /// Percent of battle credits its AI earned: 200, or 350 under Cruel AI.
    ai_income: u32,
    singleplayer: bool,
    started: bool,
}

const OLD: [Old; 5] = [
    Old { name: "singleplayer-knight", bot_aim: 3, ai_income: 200, singleplayer: true, started: true },
    Old { name: "singleplayer-padawan-cruel", bot_aim: 4, ai_income: 350, singleplayer: true, started: true },
    Old { name: "multiplayer-knight", bot_aim: 3, ai_income: 200, singleplayer: false, started: true },
    Old { name: "multiplayer-master", bot_aim: 2, ai_income: 200, singleplayer: false, started: true },
    Old { name: "multiplayer-padawan-lobby", bot_aim: 4, ai_income: 200, singleplayer: false, started: false },
];

/// A file of one fixture.
fn fixture(old: &Old, file: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/saves-0.1.1").join(old.name).join(file);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// A fixture seat's id and credentials.
fn seat(seats: &Value, who: &str) -> Seat {
    (seats[who]["playerId"].as_str().unwrap().to_owned(), seats[who]["credentials"].as_str().unwrap().to_owned())
}

/// Puts the old save in a fresh data folder, as the 0.1.1 app left it.
fn install(old: &Old) -> (tempfile::TempDir, String, Value) {
    let seats = fixture(old, "seats.json");
    let id = seats["campaignId"].as_str().unwrap().to_owned();
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().join("campaigns").join(&id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("state.json"), fixture(old, "state.json").to_string()).unwrap();
    (data, id, seats)
}

/// Starts this build's server over the installed save and checks it serves that campaign, not a new one.
async fn resume(old: &Old, data: &Path, id: &str) -> Running {
    let running = start(data, json!({ "hosting": { "singleplayer": old.singleplayer } })).await;
    assert_eq!(running.ready.match_id, id, "{}: the old save did not load", old.name);
    running
}

/// Rejoins with a saved seat; returns the socket and its first view.
async fn rejoin(client: &Client, seat: &Seat) -> (Socket, Value) {
    let mut socket = client.socket(seat).await;
    let snapshot = socket.next_of("snapshot").await;
    (socket, snapshot["view"].clone())
}

/// An old save is singleplayer or PvP, never co-op.
fn assert_mode(old: &Old, view: &Value) {
    let play = if old.singleplayer { "singleplayer" } else { "pvp" };
    assert_eq!(view["hosting"]["play"], play, "{}: the mode changed", old.name);
    assert_eq!(view["coopSide"], Value::Null, "{}", old.name);
}

/// The settings every player of `old` must see.
fn assert_kept(old: &Old, settings: &Value) {
    assert_eq!(settings["botAim"], old.bot_aim, "{}: bot aim changed", old.name);
    assert_eq!(settings["enemyBotAim"], old.bot_aim, "{}: the enemy's bots aim differently", old.name);
    assert_eq!(settings["aiIncomePercent"], old.ai_income, "{}: AI income changed", old.name);
    assert_eq!(settings["gameplay"]["respawnTurns"], 1, "{}: an old save waits one turn to respawn", old.name);
    assert_eq!((settings.get("botDifficulty"), settings.get("cruelAi")), (None, None), "{}: retired keys remain", old.name);
}

#[tokio::test]
async fn old_saves_load_keep_their_settings_and_let_their_seats_back_in() {
    for old in &OLD {
        let (data, id, seats) = install(old);
        for reload in [false, true] {
            let running = resume(old, data.path(), &id).await;
            let client = Client::new(&running);
            let host = seat(&seats, "host");
            let (host_ws, view) = rejoin(&client, &host).await;
            assert_kept(old, &view["settings"]);
            assert_mode(old, &view);
            assert_eq!(view["turn"], u32::from(old.started), "{} (reload {reload})", old.name);
            let me = view["players"].as_array().unwrap().iter().find(|row| row["id"] == host.0).expect("the host is seated");
            assert_eq!(me["isHost"], true, "{}: the host lost the campaign", old.name);
            let mut joiner_ws = None;
            if !old.singleplayer {
                let (socket, view) = rejoin(&client, &seat(&seats, "joiner")).await;
                assert_kept(old, &view["settings"]);
                joiner_ws = Some(socket);
            }
            host_ws.close().await;
            if let Some(socket) = joiner_ws {
                socket.close().await;
            }
            stop(running).await;
        }
    }
}

#[tokio::test]
async fn old_singleplayer_saves_play_on_against_the_ai() {
    for old in OLD.iter().filter(|old| old.singleplayer) {
        let (data, id, seats) = install(old);
        let running = resume(old, data.path(), &id).await;
        let (mut ws, _) = rejoin(&Client::new(&running), &seat(&seats, "host")).await;
        ws.command(1, json!({ "type": "confirmTurn" })).await;
        let moved = ws.snapshot_where(Duration::from_secs(10), |frame| frame["view"]["turn"] == 2 || frame["view"]["phase"] != "planning");
        assert!(moved.await.is_some(), "{}: the AI never played its turn", old.name);
        stop(running).await;
    }
}

#[tokio::test]
async fn old_multiplayer_saves_play_on_with_both_commanders() {
    for old in OLD.iter().filter(|old| !old.singleplayer) {
        let (data, id, seats) = install(old);
        let running = resume(old, data.path(), &id).await;
        let client = Client::new(&running);
        let (mut host, _) = rejoin(&client, &seat(&seats, "host")).await;
        let (mut joiner, _) = rejoin(&client, &seat(&seats, "joiner")).await;
        if !old.started {
            host.command(1, json!({ "type": "start" })).await;
            assert_eq!(host.until_reply(1).await.last().unwrap()["type"], "ack", "{}: the old lobby cannot start", old.name);
        }
        for (request, socket) in [(2, &mut host), (3, &mut joiner)] {
            socket.command(request, json!({ "type": "confirmTurn" })).await;
            assert_eq!(socket.until_reply(request).await.last().unwrap()["type"], "ack", "{}", old.name);
        }
        stop(running).await;
    }
}

#[tokio::test]
async fn old_multiplayer_saves_stay_team_against_team() {
    for old in OLD.iter().filter(|old| !old.singleplayer) {
        let (data, id, seats) = install(old);
        let running = resume(old, data.path(), &id).await;
        let client = Client::new(&running);
        let (mut host, _) = rejoin(&client, &seat(&seats, "host")).await;
        let (mut joiner, view) = rejoin(&client, &seat(&seats, "joiner")).await;
        assert_mode(old, &view);
        host.command(1, json!({ "type": "setCoopSide", "side": "a" })).await;
        assert_eq!(host.until_reply(1).await.last().unwrap()["type"], "rejected", "{}: an old save turned co-op", old.name);
        if old.started {
            host.command(2, json!({ "type": "confirmTurn" })).await;
            assert_eq!(host.until_reply(2).await.last().unwrap()["type"], "ack", "{}", old.name);
            let early = joiner.snapshot_where(Duration::from_secs(1), |frame| frame["view"]["turn"] == 2);
            assert!(early.await.is_none(), "{}: an AI played the other side", old.name);
        }
        stop(running).await;
    }
}

/// The campaign inside a fixture, loaded the way the server loads it.
fn loaded(old: &Old) -> Campaign {
    let (data, id, _) = install(old);
    CampaignDir::new(data.path(), &id).load().unwrap().expect("a save").campaign
}

/// Applies a command; false when the rules refuse it.
fn apply(campaign: &mut Campaign, content: &Content, actor: Actor, command: Command) -> bool {
    let mut rng = ChaCha8Rng::seed_from_u64(7);
    let mut cx = Cx { now: Millis::new(2_000_000_000_000), rng: &mut rng, content };
    campaign.handle(actor, command, &mut cx).is_ok()
}

/// The next jump on the shortest way from `side`'s ship to a world the other side owns.
fn march(campaign: &Campaign, content: &Content, side: Side) -> PlanetId {
    let galaxy = content.galaxy(campaign.meta().settings.galaxy_id.as_str()).unwrap();
    let view = campaign.view(Viewer::Commander(side), Millis::new(0));
    let from = view.fleets[side].ships.iter().find_map(|ship| ship.planet.clone()).expect("a ship");
    let mut seen = BTreeSet::from([from.clone()]);
    let mut queue: VecDeque<(PlanetId, Option<PlanetId>)> = VecDeque::from([(from, None)]);
    while let Some((at, first)) = queue.pop_front() {
        for next in galaxy.neighbors(at.as_str()) {
            if !seen.insert(next.clone()) {
                continue;
            }
            let first = first.clone().unwrap_or_else(|| next.clone());
            if view.planets.iter().any(|planet| &planet.id == next && planet.owner == Some(side.opponent())) {
                return first;
            }
            queue.push_back((next.clone(), Some(first)));
        }
    }
    panic!("no enemy world is reachable");
}

/// Side `a` marches on the enemy until a battle starts, with every seat connected so the turn clock runs.
fn fight(campaign: &mut Campaign, content: &Content) {
    let commander = |campaign: &Campaign, side: Side| campaign.office(side).commander().map_or(Actor::Ai(side), Actor::Player);
    let seats: Vec<_> = campaign.roster().iter().map(|(player, _)| player).collect();
    for player in seats {
        assert!(apply(campaign, content, Actor::System, Command::Presence { player, connected: true }));
    }
    for _ in 0..20 {
        if matches!(campaign.turn().phase, Phase::Battle { .. }) {
            return;
        }
        let to = march(campaign, content, Side::A);
        let ship = campaign.board().fleet(Side::A).ships()[0].id;
        assert!(apply(campaign, content, commander(campaign, Side::A), Command::SetOrder { ship, to }));
        for side in Side::BOTH {
            if matches!(campaign.turn().phase, Phase::Planning { .. }) {
                assert!(apply(campaign, content, commander(campaign, side), Command::ConfirmTurn));
            }
        }
    }
    panic!("no battle after 20 turns");
}

#[test]
fn old_saves_fight_with_their_bot_aim_and_the_master_reinforcement_limits() {
    let content = support::content();
    for old in OLD.iter().filter(|old| old.started) {
        let mut campaign = loaded(old);
        fight(&mut campaign, &content);
        let host = Host { ingest_port: 1, link: Link::Dial(2), max_players: None };
        let planned = plan(&campaign, &content, host, Keys { match_key: "k".to_owned(), secret: "s".to_owned() }).unwrap();

        assert_eq!(planned.plugin.bot_aim_noise_scale, old.bot_aim, "{}", old.name);
        let team_aim = planned.plugin.team_aim.map(|aim| (aim.bot_aim_noise_scale_team1, aim.bot_aim_noise_scale_team2));
        assert_eq!(team_aim, old.singleplayer.then_some((old.bot_aim, old.bot_aim)), "{}", old.name);
        let limits = planned.plugin.bot_caps.map(|caps| (caps.per_kit, caps.per_team));
        let master = if planned.plugin.max_players / 2 >= 20 { (5, 9) } else { (3, 4) };
        assert_eq!(limits, old.singleplayer.then_some(master), "{}", old.name);
    }
}

#[test]
fn old_saves_keep_the_credits_their_ai_earned() {
    for old in OLD.iter().filter(|old| old.singleplayer) {
        let campaign = loaded(old);
        assert_eq!(campaign.credit_percent(Side::B), u64::from(old.ai_income), "{}", old.name);
        assert_eq!(campaign.credit_percent(Side::A), 100, "{}: the player's income changed", old.name);
    }
}

#[tokio::test]
async fn an_app_from_before_the_change_is_told_to_update() {
    let old = &OLD[2];
    let (data, id, seats) = install(old);
    let running = resume(old, data.path(), &id).await;
    let mut socket = Client::new(&running).socket_as(&seat(&seats, "joiner"), "?protocol=3&release=0.1.1").await;

    assert_eq!(socket.next_of("welcome").await["protocolVersion"], PROTOCOL_VERSION);
    assert_eq!(socket.next_within("snapshot", Duration::from_secs(2)).await, None, "an old app must not be fed the new views");
    stop(running).await;
}

/// The settings a fresh server with `campaign` in its config shows its first player.
async fn fresh_settings(campaign: Value) -> Value {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "campaign": campaign })).await;
    let client = Client::new(&running);
    let leia = client.join("Leia").await;
    let (_, view) = rejoin(&client, &leia).await;
    stop(running).await;
    view["settings"].clone()
}

#[tokio::test]
async fn an_old_server_config_keeps_its_difficulty_as_bot_aim() {
    for (difficulty, aim) in [("padawan", 4), ("knight", 3), ("master", 2)] {
        let settings = fresh_settings(json!({ "botDifficulty": difficulty })).await;
        assert_eq!((&settings["botAim"], &settings["enemyBotAim"]), (&json!(aim), &json!(aim)), "{difficulty}");
    }
}

#[tokio::test]
async fn a_server_config_with_one_bot_aim_gives_it_to_both_teams_and_one_with_two_keeps_both() {
    let one = fresh_settings(json!({ "botAim": 1 })).await;
    assert_eq!((&one["botAim"], &one["enemyBotAim"]), (&json!(1), &json!(1)));
    let two = fresh_settings(json!({ "botAim": 1, "enemyBotAim": 5 })).await;
    assert_eq!((&two["botAim"], &two["enemyBotAim"]), (&json!(1), &json!(5)));
}

/// The mode a fresh server with `hosting` in its config reports.
async fn fresh_play(hosting: Value) -> Value {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({ "hosting": hosting })).await;
    let client = Client::new(&running);
    let leia = client.join("Leia").await;
    let (_, view) = rejoin(&client, &leia).await;
    stop(running).await;
    view["hosting"]["play"].clone()
}

#[tokio::test]
async fn an_old_server_config_keeps_its_mode() {
    assert_eq!(fresh_play(json!({ "singleplayer": true })).await, "singleplayer");
    assert_eq!(fresh_play(json!({ "singleplayer": false })).await, "pvp");
    assert_eq!(fresh_play(json!({})).await, "pvp");
    assert_eq!(fresh_play(json!({ "play": "coop" })).await, "coop");
}

#[tokio::test]
async fn a_new_campaign_starts_with_the_new_defaults() {
    let settings = fresh_settings(json!({})).await;

    assert_eq!((&settings["botAim"], &settings["enemyBotAim"]), (&json!(3), &json!(3)));
    assert_eq!(settings["aiIncomePercent"], 250);
}

/// Lists, or changes, an old campaign's saves as its host; returns the list.
async fn saves(client: &Client, host: &Seat, action: Value) -> Vec<Value> {
    let (status, body) = client.saves(host, action.clone()).await;
    assert_eq!(status, 200, "{action}: {body}");
    body["saves"].as_array().unwrap().clone()
}

#[tokio::test]
async fn old_campaigns_start_with_no_saves_and_listing_leaves_them_untouched() {
    for old in &OLD {
        let (data, id, seats) = install(old);
        let running = resume(old, data.path(), &id).await;
        let listed = saves(&Client::new(&running), &seat(&seats, "host"), json!({ "type": "list" })).await;
        assert_eq!(listed, Vec::<Value>::new(), "{}", old.name);
        stop(running).await;
        assert!(!data.path().join("campaigns").join(&id).join("saves").exists(), "{}: listing wrote something", old.name);
    }
}

#[tokio::test]
async fn old_singleplayer_campaigns_can_be_saved_and_loaded() {
    for old in OLD.iter().filter(|old| old.singleplayer) {
        let (data, id, seats) = install(old);
        let running = resume(old, data.path(), &id).await;
        let client = Client::new(&running);
        let host = seat(&seats, "host");
        let (mut ws, _) = rejoin(&client, &host).await;
        let save = saves(&client, &host, json!({ "type": "create", "name": "From 0.1.1" })).await[0]["id"].clone();
        ws.command(1, json!({ "type": "confirmTurn" })).await;
        // Against the AI the first turn may end in a battle instead of turn 2.
        let played = ws.snapshot_where(Duration::from_secs(10), |frame| frame["view"]["turn"] == 2 || frame["view"]["phase"] == "battle");
        assert!(played.await.is_some(), "{}: the turn never ended", old.name);

        saves(&client, &host, json!({ "type": "load", "saveId": save })).await;

        let loaded = ws.snapshot_where(Duration::from_secs(10), |frame| frame["view"]["turn"] == 1 && frame["view"]["phase"] == "planning");
        let view = loaded.await.unwrap_or_else(|| panic!("{}: the save did not load", old.name))["view"].clone();
        assert_kept(old, &view["settings"]);
        assert_mode(old, &view);
        ws.close().await;
        stop(running).await;
    }
}

#[tokio::test]
async fn old_multiplayer_campaigns_load_a_save_as_they_are_hosted_again() {
    for old in OLD.iter().filter(|old| !old.singleplayer && old.started) {
        let (data, id, seats) = install(old);
        let (host, joiner) = (seat(&seats, "host"), seat(&seats, "joiner"));
        let running = resume(old, data.path(), &id).await;
        let client = Client::new(&running);
        let save = saves(&client, &host, json!({ "type": "create", "name": "Before the fight" })).await[0]["id"].clone();
        stop(running).await;

        let running = start(data.path(), json!({ "hosting": { "singleplayer": false }, "loadSave": save })).await;
        assert_eq!(running.ready.match_id, id, "{}", old.name);
        let client = Client::new(&running);
        let (_host_ws, view) = rejoin(&client, &host).await;
        let (_joiner_ws, _) = rejoin(&client, &joiner).await;
        assert_kept(old, &view["settings"]);
        assert_eq!(view["turn"], 1, "{}", old.name);
        stop(running).await;
    }
}

#[tokio::test]
async fn an_old_campaign_still_in_its_lobby_has_nothing_to_save() {
    let old = &OLD[4];
    let (data, id, seats) = install(old);
    let running = resume(old, data.path(), &id).await;
    let (status, body) = Client::new(&running).saves(&seat(&seats, "host"), json!({ "type": "create", "name": "Too early" })).await;
    assert_eq!((status, body["error"]["code"].as_str()), (409, Some("not_started")));
    stop(running).await;
}
