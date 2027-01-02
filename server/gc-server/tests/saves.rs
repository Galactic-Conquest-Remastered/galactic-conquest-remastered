//! A campaign's saves over the real server: who may use them, what loading does, and loading before hosting.

mod server_support;

use std::path::{Path, PathBuf};
use std::time::Duration;

use gc_server::config::Env;
use gc_server::server::{self, Running};
use serde_json::{Value, json};
use server_support::{Client, Seat, Socket, config, content_dir, start, stop};

/// How long a turn may take to resolve.
const RESOLVES_WITHIN: Duration = Duration::from_secs(10);

/// A started campaign with its server, its host and one socket per seat (the host's first).
struct Game {
    running: Running,
    client: Client,
    host: Seat,
    sockets: Vec<Socket>,
}

/// Starts a campaign of `play` over `data`; a friend joins unless it is singleplayer.
async fn game(data: &Path, play: &str) -> Game {
    let running = start(data, json!({ "hosting": { "play": play } })).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let friend = if play == "singleplayer" { None } else { Some(client.join("Friend").await) };
    let (status, body) = client.register_and_login(&host).await;
    assert_eq!(status, 200, "{body}");
    let mut sockets = vec![client.socket(&host).await];
    if let Some(friend) = &friend {
        sockets.push(client.socket(friend).await);
    }
    for socket in &mut sockets {
        socket.next_of("snapshot").await;
    }
    sockets[0].command(1, json!({ "type": "start" })).await;
    assert_eq!(sockets[0].until_reply(1).await.last().unwrap()["type"], "ack");
    Game { running, client, host, sockets }
}

/// Sends one save action as the host and returns the list it answers with.
async fn saves(client: &Client, host: &Seat, action: Value) -> Vec<Value> {
    let (status, body) = client.saves(host, action.clone()).await;
    assert_eq!(status, 200, "{action}: {body}");
    body["saves"].as_array().unwrap().clone()
}

/// The status and error code of a refused save action.
async fn refused(client: &Client, seat: &Seat, action: Value) -> (u16, String) {
    let (status, body) = client.saves(seat, action).await;
    (status, body["error"]["code"].as_str().unwrap_or_default().to_owned())
}

/// The names of a save list, in order.
fn names(list: &[Value]) -> Vec<&str> {
    list.iter().map(|save| save["name"].as_str().unwrap()).collect()
}

/// True for a view from after the first planning turn. Against the AI that turn may end in a battle instead of turn 2.
fn moved_on(view: &Value) -> bool {
    view["turn"] == 2 || view["phase"] == "battle"
}

/// Has every socket confirm the first planning turn, with request ids from `request`, and waits for it to resolve.
async fn play_turn(sockets: &mut [Socket], request: u64) {
    let ended = |frame: &Value| frame["type"] == "snapshot" && moved_on(&frame["view"]);
    // What follows the turn can reach a socket before the reply to its own confirm does.
    let mut seen = false;
    for (seat, socket) in sockets.iter_mut().enumerate() {
        socket.command(request, json!({ "type": "confirmTurn" })).await;
        // In co-op only the commander's confirm counts, so the other seat's may come too late.
        let frames = socket.until_reply(request).await;
        seen |= seat == 0 && frames.iter().any(ended);
    }
    assert!(seen || sockets[0].snapshot_where(RESOLVES_WITHIN, ended).await.is_some(), "the turn never ended");
}

/// The view a returning `seat` of the server over `data`, started with `extra`, sees first.
async fn view_after_restart(data: &Path, extra: Value, seat: &Seat) -> Value {
    let running = start(data, extra).await;
    let mut socket = Client::new(&running).socket(seat).await;
    let view = socket.next_of("snapshot").await["view"].clone();
    socket.close().await;
    stop(running).await;
    view
}

/// The saves folder of the one campaign in `data`.
fn saves_folder(data: &Path) -> PathBuf {
    std::fs::read_dir(data.join("campaigns")).unwrap().next().unwrap().unwrap().path().join("saves")
}

#[tokio::test]
async fn the_host_makes_renames_overrides_and_deletes_saves() {
    let data = tempfile::tempdir().unwrap();
    let mut game = game(data.path(), "pvp").await;
    let (client, host) = (&game.client, &game.host);
    assert_eq!(saves(client, host, json!({ "type": "list" })).await, Vec::<Value>::new());

    let made = saves(client, host, json!({ "type": "create", "name": "  First  " })).await;
    assert_eq!(names(&made), ["First"], "the name is trimmed");
    assert_eq!(made[0]["turn"], 1);
    assert!(made[0]["savedAt"].as_u64().is_some_and(|at| at > 0), "{made:?}");
    tokio::time::sleep(Duration::from_millis(20)).await;
    let two = saves(client, host, json!({ "type": "create", "name": "Second" })).await;
    assert_eq!(names(&two), ["Second", "First"], "newest first");
    let first = two[1]["id"].clone();

    let renamed = saves(client, host, json!({ "type": "rename", "saveId": first, "name": "Start" })).await;
    assert_eq!(names(&renamed), ["Second", "Start"]);
    assert_eq!(renamed[1]["savedAt"], two[1]["savedAt"], "renaming is not saving");

    play_turn(&mut game.sockets, 2).await;
    let (client, host) = (&game.client, &game.host);
    let over = saves(client, host, json!({ "type": "overwrite", "saveId": first, "name": "Turn two" })).await;
    assert_eq!(names(&over), ["Turn two", "Second"]);
    assert_eq!((&over[0]["id"], &over[0]["turn"]), (&first, &json!(2)));

    let left = saves(client, host, json!({ "type": "delete", "saveId": first })).await;
    assert_eq!(names(&left), ["Second"]);
    stop(game.running).await;
}

#[tokio::test]
async fn only_the_host_reaches_the_saves() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    let friend = client.join("Friend").await;
    assert_eq!(client.register_and_login(&host).await.0, 200);

    for action in [
        json!({ "type": "list" }),
        json!({ "type": "create", "name": "Mine" }),
        json!({ "type": "overwrite", "saveId": "abcd1234", "name": "Mine" }),
        json!({ "type": "rename", "saveId": "abcd1234", "name": "Mine" }),
        json!({ "type": "delete", "saveId": "abcd1234" }),
        json!({ "type": "load", "saveId": "abcd1234" }),
    ] {
        assert_eq!(refused(&client, &friend, action.clone()).await, (403, "not_host".to_owned()), "{action}");
        let stranger = (host.0.clone(), "not-the-credentials".to_owned());
        assert_eq!(refused(&client, &stranger, action.clone()).await.0, 401, "{action}");
    }
    stop(running).await;
}

#[tokio::test]
async fn a_lobby_has_nothing_to_save() {
    let data = tempfile::tempdir().unwrap();
    let running = start(data.path(), json!({})).await;
    let client = Client::new(&running);
    let host = client.join("Host").await;
    assert_eq!(client.register_and_login(&host).await.0, 200);

    assert_eq!(refused(&client, &host, json!({ "type": "create", "name": "Early" })).await, (409, "not_started".to_owned()));
    assert_eq!(saves(&client, &host, json!({ "type": "list" })).await, Vec::<Value>::new());
    stop(running).await;
}

#[tokio::test]
async fn bad_names_unknown_saves_and_made_up_actions_are_refused_and_change_nothing() {
    let data = tempfile::tempdir().unwrap();
    let game = game(data.path(), "singleplayer").await;
    let (client, host) = (&game.client, &game.host);
    let save = saves(client, host, json!({ "type": "create", "name": "Kept" })).await[0].clone();

    for name in [String::new(), "   ".to_owned(), "a\nb".to_owned(), "x".repeat(65)] {
        for action in [
            json!({ "type": "create", "name": name }),
            json!({ "type": "rename", "saveId": save["id"], "name": name }),
            json!({ "type": "overwrite", "saveId": save["id"], "name": name }),
        ] {
            assert_eq!(refused(client, host, action.clone()).await, (400, "bad_save_name".to_owned()), "{action}");
        }
    }
    for id in ["absent00", "../state", "..", ""] {
        for action in [
            json!({ "type": "overwrite", "saveId": id, "name": "New" }),
            json!({ "type": "rename", "saveId": id, "name": "New" }),
            json!({ "type": "delete", "saveId": id }),
            json!({ "type": "load", "saveId": id }),
        ] {
            assert_eq!(refused(client, host, action.clone()).await, (404, "save_missing".to_owned()), "{action}");
        }
    }
    assert_eq!(client.saves(host, json!({ "type": "wipe" })).await.0, 400);
    assert_eq!(client.saves(host, json!({ "type": "delete", "saveId": save["id"], "all": true })).await.0, 400);
    assert_eq!(saves(client, host, json!({ "type": "list" })).await, vec![save]);
    stop(game.running).await;
}

#[tokio::test]
async fn a_campaign_keeps_at_most_two_hundred_saves() {
    let data = tempfile::tempdir().unwrap();
    let game = game(data.path(), "singleplayer").await;
    let folder = saves_folder(data.path());
    std::fs::create_dir_all(&folder).unwrap();
    for n in 0..200 {
        let save = json!({ "schemaVersion": 1, "name": "Old", "turn": 1, "savedAt": 1 });
        std::fs::write(folder.join(format!("save{n:04}.json")), save.to_string()).unwrap();
    }

    let over = refused(&game.client, &game.host, json!({ "type": "create", "name": "One more" })).await;

    assert_eq!(over, (409, "too_many_saves".to_owned()));
    stop(game.running).await;
}

#[tokio::test]
async fn loading_in_singleplayer_takes_the_game_back_and_tells_the_players() {
    let data = tempfile::tempdir().unwrap();
    let mut game = game(data.path(), "singleplayer").await;
    let save = saves(&game.client, &game.host, json!({ "type": "create", "name": "Before" })).await[0]["id"].clone();
    play_turn(&mut game.sockets, 2).await;
    game.sockets[0].frames_within(Duration::from_millis(300)).await;

    saves(&game.client, &game.host, json!({ "type": "load", "saveId": save })).await;

    let frames = game.sockets[0].frames_within(Duration::from_secs(1)).await;
    let told = frames.iter().filter(|frame| frame["type"] == "events").flat_map(|frame| frame["events"].as_array().unwrap());
    assert!(told.clone().any(|event| event == &json!({ "type": "saveLoaded", "name": "Before" })), "{frames:?}");
    let view = &frames.iter().rfind(|frame| frame["type"] == "snapshot").expect("the loaded view")["view"];
    assert_eq!((&view["turn"], &view["phase"]), (&json!(1), &json!("planning")));

    // The same socket plays on from the loaded turn, and the save is still there.
    play_turn(&mut game.sockets, 3).await;
    assert_eq!(names(&saves(&game.client, &game.host, json!({ "type": "list" })).await), ["Before"]);
    stop(game.running).await;
}

#[tokio::test]
async fn a_load_and_the_saves_survive_a_restart() {
    let data = tempfile::tempdir().unwrap();
    let solo = json!({ "hosting": { "play": "singleplayer" } });
    let mut game = game(data.path(), "singleplayer").await;
    let save = saves(&game.client, &game.host, json!({ "type": "create", "name": "Before" })).await[0]["id"].clone();
    play_turn(&mut game.sockets, 2).await;
    saves(&game.client, &game.host, json!({ "type": "load", "saveId": save })).await;
    let host = game.host.clone();
    drop(game.sockets);
    stop(game.running).await;

    let view = view_after_restart(data.path(), solo.clone(), &host).await;
    assert_eq!((&view["turn"], &view["phase"]), (&json!(1), &json!("planning")));
    let running = start(data.path(), solo).await;
    assert_eq!(names(&saves(&Client::new(&running), &host, json!({ "type": "list" })).await), ["Before"]);
    stop(running).await;
}

#[tokio::test]
async fn a_campaign_with_other_players_cannot_load_while_it_is_running() {
    for play in ["pvp", "coop"] {
        let data = tempfile::tempdir().unwrap();
        let game = game(data.path(), play).await;
        let save = saves(&game.client, &game.host, json!({ "type": "create", "name": "Kept" })).await[0]["id"].clone();

        let told = refused(&game.client, &game.host, json!({ "type": "load", "saveId": save })).await;

        assert_eq!(told, (409, "not_singleplayer".to_owned()), "{play}");
        stop(game.running).await;
    }
}

/// A two-player campaign saved at turn 1 and played on, then stopped; returns the save id and the host.
async fn stopped_after_a_turn(data: &Path, play: &str) -> (Value, Seat) {
    let mut game = game(data, play).await;
    let save = saves(&game.client, &game.host, json!({ "type": "create", "name": "Turn one" })).await[0]["id"].clone();
    play_turn(&mut game.sockets, 2).await;
    let host = game.host.clone();
    drop(game.sockets);
    stop(game.running).await;
    (save, host)
}

#[tokio::test]
async fn a_campaign_with_other_players_loads_a_save_as_it_is_hosted_again() {
    for play in ["pvp", "coop"] {
        let data = tempfile::tempdir().unwrap();
        let (save, host) = stopped_after_a_turn(data.path(), play).await;
        let extra = json!({ "hosting": { "play": play }, "loadSave": save });

        let view = view_after_restart(data.path(), extra, &host).await;

        assert_eq!((&view["turn"], &view["phase"]), (&json!(1), &json!("planning")), "{play}");
        assert_eq!(view["hosting"]["play"], play);
        assert_eq!(view["players"].as_array().unwrap().len(), 2, "{play}: a seat was lost");
    }
}

/// Why a server over `data` with `extra` refused to start.
async fn start_error(data: &Path, extra: Value) -> String {
    match server::start(config(data, extra), &content_dir(), &Env::default()).await {
        Ok(_) => panic!("the server started"),
        Err(err) => format!("{err:#}"),
    }
}

#[tokio::test]
async fn a_server_does_not_start_on_a_save_it_cannot_load() {
    let data = tempfile::tempdir().unwrap();
    let (save, host) = stopped_after_a_turn(data.path(), "pvp").await;
    let file = saves_folder(data.path()).join(format!("{}.json", save.as_str().unwrap()));

    for id in ["absent00", "../state"] {
        assert!(start_error(data.path(), json!({ "loadSave": id })).await.contains("not in this campaign"), "{id}");
    }
    let dedicated = json!({ "hosting": { "mode": "dedicated" }, "loadSave": save });
    assert!(start_error(data.path(), dedicated).await.contains("local hosting"));
    let good = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, "{").unwrap();
    assert!(start_error(data.path(), json!({ "loadSave": save })).await.contains("could not be read"));
    std::fs::write(&file, good).unwrap();

    // None of the refusals touched the campaign.
    assert_eq!(view_after_restart(data.path(), json!({}), &host).await["turn"], 2);
}
