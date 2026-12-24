// Starts a listen server for one battle, launching Battlefront when it is not already running.
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;

use crate::mods::{client_side_mods, raw_mods_for, ModIdentity};

use super::bots;
use super::module_log;
use super::MENU_LOAD_TIMEOUT;
use super::grpc::{self, ListenSpec};
use super::join::{self, redact_secrets};
use super::wrapper::{self, HostedLaunch};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListenStartBody {
    name: String,
    map: String,
    mode: String,
    password: String,
    max_players: u32,
    ready_timeout_seconds: Option<u64>,
    #[serde(default)]
    mods: Vec<ModIdentity>,
    #[serde(default)]
    plugin_dir: Option<String>,
}

// Fields for one battle. Debug output hides the password.
pub struct ListenStart {
    pub name: String,
    pub map: String,
    pub mode: String,
    pub password: String,
    pub max_players: u32,
    pub ready_timeout: Duration,
    pub mods: Vec<ModIdentity>,
    pub plugin_dir: Option<String>,
}

impl std::fmt::Debug for ListenStart {
    // Password is never shown.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ListenStart")
            .field("name", &self.name)
            .field("map", &self.map)
            .field("mode", &self.mode)
            .field("max_players", &self.max_players)
            .field("mods", &self.mods)
            .field("plugin_dir", &self.plugin_dir)
            .field("password", &"[redacted]")
            .finish()
    }
}

// Rejects pluginDir values that cannot be passed to the game process.
fn validate_plugin_dir(value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err("pluginDir must not be empty.".to_string());
    }
    if value.contains('\0') {
        return Err("pluginDir must not contain NUL.".to_string());
    }
    if !Path::new(value).is_absolute() {
        return Err("pluginDir must be an absolute path.".to_string());
    }
    Ok(())
}

// Parses the shell JSON body. Rejects an empty map, mode, or name.
pub fn parse_start(body: &str) -> Result<ListenStart, String> {
    let parsed: ListenStartBody =
        serde_json::from_str(body).map_err(|_| "Battle start body was not valid JSON.".to_string())?;
    if parsed.name.trim().is_empty() || parsed.map.trim().is_empty() || parsed.mode.trim().is_empty() {
        return Err("Battle start needs a name, map, and mode.".to_string());
    }
    if parsed.password.is_empty() {
        return Err("Battle start is missing a password.".to_string());
    }
    if parsed.max_players == 0 || parsed.max_players > 64 {
        return Err("maxPlayers must be from 1 to 64.".to_string());
    }
    let seconds = parsed.ready_timeout_seconds.unwrap_or(90).clamp(5, 600);
    let plugin_dir = match parsed.plugin_dir {
        None => None,
        Some(dir) => {
            validate_plugin_dir(&dir)?;
            Some(dir)
        }
    };
    Ok(ListenStart {
        name: parsed.name,
        map: parsed.map,
        mode: parsed.mode,
        password: parsed.password,
        max_players: parsed.max_players,
        ready_timeout: Duration::from_secs(seconds),
        mods: parsed.mods,
        plugin_dir,
    })
}

// Strips the match password from a message before it is returned to the master.
pub fn redact_start_error(text: &str, password: &str) -> String {
    redact_secrets(text, &[password])
}

// The Kyber server id a listen start returned.
pub struct ListenOutcome {
    pub server_id: String,
    /// The password of a server that was reused rather than started: a level change keeps the one it started with.
    pub password: Option<String>,
}

// The host's game is the battle server, so it loads the campaign's `required` mods plus this player's client-side
// ones from `own`. Joiners are only asked for gameplay mods, so nothing else from `own` is added. `own`'s load order
// is kept when it has every required mod.
fn host_mods(required: &[ModIdentity], own: &[ModIdentity], client_side: &[ModIdentity]) -> Vec<ModIdentity> {
    let extra = |entry: &&ModIdentity| !required.contains(entry) && client_side.contains(entry);
    if required.iter().all(|entry| own.contains(entry)) {
        return own.iter().filter(|entry| required.contains(entry) || extra(entry)).cloned().collect();
    }
    required.iter().chain(own.iter().filter(extra)).cloned().collect()
}

// Starts the listen server. Launches Battlefront when it is not running or runs other mods; `on_game` records a game
// this call launched while the boot lock is still held.
pub fn start_listen(mut start: ListenStart, on_game: impl FnOnce(u32) -> Result<(), String>) -> Result<ListenOutcome, String> {
    start.mods = host_mods(&start.mods, &super::own_mods(), &client_side_mods());
    super::cancel_hold();
    let _boot_guard = super::lock_boot();
    super::cancel_hold();
    super::set_parked_idle(false);
    super::set_parked_throttle(false);
    let password = start.password.clone();
    let generation = bots::begin();
    let cursor = module_log::log_cursor();
    let max_players = start.max_players;
    let has_plugin = start.plugin_dir.is_some();
    if let Some(port) = join::interface_port() {
        if join::port_open(port) && super::parked_with(&start.mods) {
            // A game still hosting the last battle's server moves it to this map; one at the menu starts a server.
            let switched = if grpc::poll_registered_id(port).is_some() {
                match switch_level(port, &start) {
                    Ok(outcome) => outcome,
                    // The switch took the game down: boot it afresh for this battle below.
                    Err(error) if !join::port_open(port) => {
                        crate::app_log::info("kyber", &format!("map switch lost Battlefront, cold boot follows: {}", redact_start_error(&error, &password)));
                        None
                    }
                    Err(error) => return Err(redact_start_error(&error, &password)),
                }
            } else {
                None
            };
            let outcome = match switched {
                Some(outcome) => Some(outcome),
                None if join::port_open(port) => {
                    let server_id = module_log::wait_until_loaded(port, MENU_LOAD_TIMEOUT)
                        .and_then(|()| grpc::host_server(port, listen_spec(&start)))
                        .map_err(|error| redact_start_error(&crash_or(error, port), &password))?;
                    super::remember_hosted(super::HostedServer {
                        password: password.clone(),
                        max_players,
                        map: start.map.clone(),
                        mode: start.mode.clone(),
                    });
                    Some(ListenOutcome { server_id, password: None })
                }
                None => None,
            };
            if let Some(outcome) = outcome {
                if !has_plugin {
                    bots::spawn_fill(generation, port, max_players, cursor);
                }
                return Ok(outcome);
            }
        }
    }
    if let Some(ref dir) = start.plugin_dir {
        if !Path::new(dir).join("plugin.json").is_file() {
            return Err("Plugin directory is missing plugin.json.".to_string());
        }
    }
    let raw_mods = raw_mods_for(&start.mods).map_err(|error| redact_start_error(&error, &password))?;
    let mods = start.mods.clone();
    let map = start.map.clone();
    let mode = start.mode.clone();
    crate::game_session::retire();
    let hosted = wrapper::start_hosted(&HostedLaunch {
        name: start.name,
        map: start.map,
        mode: start.mode,
        password: start.password,
        max_players: start.max_players,
        ready_timeout: start.ready_timeout,
        raw_mods,
        plugin_dir: start.plugin_dir,
    })
    .map_err(|error| redact_start_error(&error.message, &password))?;
    super::remember_parked_mods(&mods);
    super::remember_hosted(super::HostedServer { password: password.clone(), max_players, map, mode });
    on_game(hosted.pid)?;
    let port = join::interface_port().ok_or_else(|| "Kyber interface port was not reserved.".to_string())?;
    if !has_plugin {
        bots::spawn_fill(generation, port, max_players, cursor);
    }
    Ok(ListenOutcome {
        server_id: hosted.server_id,
        password: None,
    })
}

// Moves the last battle's running server to the battle's map with Kyber.LoadLevel, which never passes through the
// menu (StartServer would). The server keeps its id, name, password, and player cap, so None when this battle needs
// a higher cap or this shell did not start it: the caller then starts a server from the menu or boots Battlefront
// afresh.
fn switch_level(port: u16, start: &ListenStart) -> Result<Option<ListenOutcome>, String> {
    let Some(hosted) = super::hosted_server().filter(|hosted| hosted.max_players >= start.max_players) else {
        return Ok(None);
    };
    let command = load_level_command(&start.map, &start.mode)?;
    module_log::wait_until_loaded(port, MENU_LOAD_TIMEOUT)?;
    module_log::expect_level_change();
    grpc::run_command(port, &command)?;
    module_log::wait_until_loaded(port, start.ready_timeout)?;
    let server_id = grpc::poll_registered_id(port).ok_or_else(|| "Kyber did not report the running server's id.".to_string())?;
    super::remember_hosted(super::HostedServer {
        password: hosted.password.clone(),
        max_players: hosted.max_players,
        map: start.map.clone(),
        mode: start.mode.clone(),
    });
    Ok(Some(ListenOutcome { server_id, password: Some(hosted.password) }))
}

// The console line that loads `map` in `mode`; refused when either is empty or holds whitespace, which would split
// the command.
pub(super) fn load_level_command(map: &str, mode: &str) -> Result<String, String> {
    if [map, mode].iter().any(|part| part.is_empty() || part.chars().any(char::is_whitespace)) {
        return Err("The battle map and mode must each be a single word.".to_string());
    }
    Ok(format!("Kyber.LoadLevel {map} {mode}"))
}

// The plain crash message when the game is gone, else the error as it came.
fn crash_or(error: String, port: u16) -> String {
    if join::port_open(port) { error } else { module_log::GAME_CRASHED.to_string() }
}

// gRPC body for a game that is already running.
fn listen_spec(start: &ListenStart) -> ListenSpec {
    ListenSpec {
        name: start.name.clone(),
        map: start.map.clone(),
        mode: start.mode.clone(),
        password: start.password.clone(),
        max_players: start.max_players,
        ready_timeout: start.ready_timeout,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A level change is one console line; a map or mode that would split it is refused.
    #[test]
    fn load_level_command_is_one_line() {
        assert_eq!(
            load_level_command("Levels/MP/Hoth_01/Hoth_01", "PlanetaryBattles").unwrap(),
            "Kyber.LoadLevel Levels/MP/Hoth_01/Hoth_01 PlanetaryBattles"
        );
        assert!(load_level_command("Levels/MP/Hoth_01/Hoth_01 Kyber.Quit", "PlanetaryBattles").is_err());
        assert!(load_level_command("", "PlanetaryBattles").is_err());
    }

    // JSON in, password kept off Debug.
    #[test]
    fn parses_a_start_body_and_hides_the_password() {
        let start = parse_start(
            r#"{"name":"GC Hoth","map":"Levels/MP/Hoth_01/Hoth_01","mode":"PlanetaryBattles","password":"pw-secret","maxPlayers":40}"#,
        )
        .expect("parse");
        assert_eq!(start.map, "Levels/MP/Hoth_01/Hoth_01");
        assert_eq!(start.max_players, 40);
        let rendered = format!("{start:?}");
        assert!(!rendered.contains("pw-secret"));
        assert!(rendered.contains("[redacted]"));
    }

    // A bad body does not echo itself back.
    #[test]
    fn rejects_invalid_json_without_the_body() {
        let error = parse_start("not-json-password").expect_err("bad");
        assert!(!error.contains("not-json-password"));
    }

    // Absolute pluginDir is accepted and shown on Debug.
    #[test]
    fn parse_start_accepts_absolute_plugin_dir() {
        let start = parse_start(
            r#"{"name":"GC","map":"Levels/MP/Hoth_01/Hoth_01","mode":"PlanetaryBattles","password":"pw","maxPlayers":8,"pluginDir":"C:/staging/gc-conquest"}"#,
        )
        .expect("parse");
        assert_eq!(
            start.plugin_dir.as_deref(),
            Some("C:/staging/gc-conquest")
        );
        assert!(format!("{start:?}").contains("gc-conquest"));
    }

    // Relative pluginDir is rejected.
    #[test]
    fn parse_start_rejects_relative_plugin_dir() {
        let error = parse_start(
            r#"{"name":"GC","map":"Levels/MP/Hoth_01/Hoth_01","mode":"PlanetaryBattles","password":"pw","maxPlayers":8,"pluginDir":"staging/gc-conquest"}"#,
        )
        .expect_err("relative");
        assert!(error.contains("absolute"));
    }

    // pluginDir may be omitted.
    #[test]
    fn parse_start_accepts_missing_plugin_dir() {
        let start = parse_start(
            r#"{"name":"GC","map":"Levels/MP/Hoth_01/Hoth_01","mode":"PlanetaryBattles","password":"pw","maxPlayers":8}"#,
        )
        .expect("parse");
        assert!(start.plugin_dir.is_none());
    }

    // Mod identities with version 1, in the order named.
    fn mods(names: &[&str]) -> Vec<ModIdentity> {
        names.iter().map(|name| ModIdentity { name: (*name).to_string(), version: "1".to_string() }).collect()
    }

    // The host's client-side mods join the campaign's, in the host's own load order.
    #[test]
    fn host_loads_its_client_side_mods_in_its_own_order() {
        let got = host_mods(&mods(&["IOI", "EraLock"]), &mods(&["Skin", "IOI", "EraLock"]), &mods(&["Skin"]));
        assert_eq!(got, mods(&["Skin", "IOI", "EraLock"]));
    }

    // A gameplay mod the campaign does not require is never added: joiners would be asked for it.
    #[test]
    fn host_adds_nothing_but_client_side_mods() {
        let got = host_mods(&mods(&["IOI"]), &mods(&["IOI", "Stale", "Skin"]), &mods(&["Skin"]));
        assert_eq!(got, mods(&["IOI", "Skin"]));
        assert_eq!(host_mods(&mods(&["IOI"]), &mods(&["IOI", "Removed"]), &[]), mods(&["IOI"]));
    }

    // A list the map sent before the campaign's mods changed still gives every required mod.
    #[test]
    fn a_stale_own_list_keeps_every_required_mod() {
        let got = host_mods(&mods(&["IOI", "New"]), &mods(&["Skin", "IOI"]), &mods(&["Skin"]));
        assert_eq!(got, mods(&["IOI", "New", "Skin"]));
        assert_eq!(host_mods(&mods(&["IOI"]), &[], &[]), mods(&["IOI"]));
    }
}
