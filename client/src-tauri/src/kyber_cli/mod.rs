// Kyber CLI wrapper. Binaries live in third_party/kyber-cli.
mod auth;
mod bots;
mod bundle;
mod grpc;
mod join;
mod listen;
mod module;
mod module_log;
mod shell_host;
mod wrapper;

pub use auth::{cancel_sign_in, ensure_auth, identity, KyberIdentity};
pub use shell_host::ShellHost;
pub use join::join_match;
pub use wrapper::{boot_epoch, cancel_boots, ensure_local_plugin, is_shutting_down, request_shutdown, start, stop};

static BOOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Longest wait for a running Battlefront to finish loading its menu before it hosts or joins (big mod sets load
/// slowly).
const MENU_LOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

// The mods the parked Battlefront was started with; a battle that needs others restarts it.
static PARKED_MODS: std::sync::Mutex<Option<Vec<(String, String)>>> = std::sync::Mutex::new(None);

// A mod list as sorted (name, version) pairs, so order does not matter.
fn mod_key(mods: &[crate::mods::ModIdentity]) -> Vec<(String, String)> {
    let mut key: Vec<(String, String)> = mods.iter().map(|entry| (entry.name.clone(), entry.version.clone())).collect();
    key.sort();
    key
}

// True when two mod lists name the same mods, in any order.
pub fn same_mods(left: &[crate::mods::ModIdentity], right: &[crate::mods::ModIdentity]) -> bool {
    mod_key(left) == mod_key(right)
}

// Records the mods a freshly started Battlefront runs; it hosts no server yet.
pub fn remember_parked_mods(mods: &[crate::mods::ModIdentity]) {
    *PARKED_MODS.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(mod_key(mods));
    *hosted() = None;
}

/// The server the running Battlefront hosts: the password and player cap it was started with, which a level change
/// keeps, and the level it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HostedServer {
    pub password: String,
    pub max_players: u32,
    /// The map and mode the server runs (its last battle's).
    pub map: String,
    pub mode: String,
    /// True once the battle on `map` is over and the server was reloaded to hold its players until the next battle.
    pub holding: bool,
}

static HOSTED: std::sync::Mutex<Option<HostedServer>> = std::sync::Mutex::new(None);

// Locks the hosted server record, recovering from a poisoned lock.
fn hosted() -> std::sync::MutexGuard<'static, Option<HostedServer>> {
    HOSTED.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Records the server the running Battlefront just started hosting.
fn remember_hosted(server: HostedServer) {
    *hosted() = Some(server);
}

// The server the running Battlefront hosts, if it started one.
fn hosted_server() -> Option<HostedServer> {
    hosted().clone()
}

// True unless the parked Battlefront runs mods that crash the menu load (see `mods::can_load_menu`).
pub(crate) fn parked_can_load_menu() -> bool {
    PARKED_MODS
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .as_ref()
        .is_none_or(|key| crate::mods::can_load_menu(key.iter().map(|(name, _)| name.as_str())))
}

// True when the parked Battlefront runs exactly `mods`.
pub fn parked_with(mods: &[crate::mods::ModIdentity]) -> bool {
    PARKED_MODS.lock().unwrap_or_else(|poison| poison.into_inner()).as_ref() == Some(&mod_key(mods))
}

// Serializes Battlefront boots and live-session transitions across pre-warm, join, and host start.
pub fn lock_boot() -> std::sync::MutexGuard<'static, ()> {
    BOOT_LOCK.lock().unwrap_or_else(|poison| poison.into_inner())
}

// True when a remembered Kyber interface port is currently accepting connections.
pub fn is_interface_open() -> bool {
    join::interface_port().is_some_and(join::port_open)
}

// Tells a running Battlefront session to leave the active server and return to the FrontEnd menu (a battle's end or
// a player leaving it), and stops any bot fill still feeding that server. A host's server stops, so its next battle
// starts a new one. A game whose mods cannot load the menu stays on its server instead (the menu would crash it); the
// next battle moves that server to its map with Kyber.LoadLevel, and a host that stays reloads its map at once
// (`hold_on_server`). A game that is not running, or sits at the menu, has nothing to leave.
pub fn leave_battle() -> Result<(), String> {
    bots::begin();
    let Some(port) = join::interface_port() else {
        log_leave("skipped: no remembered Kyber interface port");
        return Ok(());
    };
    if !join::port_open(port) {
        log_leave(&format!("skipped: interface port {port} is closed"));
        return Ok(());
    }
    if !parked_can_load_menu() {
        log_leave("kept Battlefront on its server: its mods cannot load the menu");
        hold_on_server(port);
        return Ok(());
    }
    // A game already at the menu ignores the leave, so the level change it would announce never comes and the next
    // join or host start would wait out the menu timeout. A game still loading a battle reports no server yet, but
    // Kyber applies the leave once the level is in.
    let hosting = hosted().is_some();
    let at_menu = is_at_menu(hosting, grpc::client_server_id(port), module_log::is_level_loaded());
    match grpc::leave_server(port) {
        Ok(()) => {
            *hosted() = None;
            if at_menu {
                log_leave(&format!("Kyber.LeaveServer sent on port {port}; the game was already at the menu"));
            } else {
                module_log::expect_level_change();
                log_leave(&format!("Kyber.LeaveServer sent on port {port}"));
            }
            Ok(())
        }
        Err(error) => {
            log_leave(&format!("Kyber.LeaveServer failed on port {port}: {error}"));
            Err(format!("Battlefront did not leave the battle server: {error}"))
        }
    }
}

// True when the game sits at the menu: it hosts nothing, the module answered that it is joined to no server, and its
// current level has finished loading (a game still loading a battle reports no server yet).
fn is_at_menu(hosting: bool, joined: Result<Option<String>, String>, level_loaded: bool) -> bool {
    !hosting && matches!(joined, Ok(None)) && level_loaded
}

// Reloads the map of the server this game hosts, once per battle, so the server waits for the next battle in a live
// round. Kyber in GC mode skips stock's level advance at a round's end, and a server left on its end-of-round screen
// for a minute crashed the host's graphics driver when the next battle's map loaded (a load at the round's end did
// not). Stock Kyber advances at once, and the other Galactic Conquest mod restarts the round as soon as it has the
// result. A failed reload leaves the server as it was. The holding round can end too while players plan, so
// `keep_holding` reloads again after each of its round ends until the next battle starts.
fn hold_on_server(port: u16) {
    let Some(server) = hosted().as_mut().filter(|server| !server.holding).map(|server| {
        server.holding = true;
        server.clone()
    }) else {
        return;
    };
    let cursor = module_log::log_cursor();
    if reload_to_hold(port, &server) {
        let generation = HOLD_GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        std::thread::spawn(move || keep_holding(port, generation, cursor));
    }
}

/// Numbers each hold, so the watcher of an older one stops.
static HOLD_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The line Kyber logs when the server's round ends.
const ROUND_ENDED_LINE: &str = "[Server] Game ended";

// Sends the LoadLevel that holds `server` on its map; true when it was sent.
fn reload_to_hold(port: u16, server: &HostedServer) -> bool {
    module_log::expect_level_change();
    match grpc::run_command(port, &format!("Kyber.LoadLevel {} {}", server.map, server.mode)) {
        Ok(()) => {
            log_leave(&format!("reloaded {} {} on port {port} to hold the server until the next battle", server.map, server.mode));
            true
        }
        Err(error) => {
            log_leave(&format!("could not reload {} {} on port {port}: {error}", server.map, server.mode));
            false
        }
    }
}

// Watches the module log while the server holds and reloads its map after each round end there; stops once the
// next battle switches the server (it clears `holding`), a newer hold starts, or the game closes.
fn keep_holding(port: u16, generation: u64, mut cursor: module_log::LogCursor) {
    let mut pending = String::new();
    loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let current = || HOLD_GENERATION.load(std::sync::atomic::Ordering::SeqCst) == generation;
        let Some(server) = hosted_server().filter(|server| server.holding && current()) else {
            return;
        };
        if !join::port_open(port) {
            return;
        }
        module_log::follow_log(&mut cursor, module_log::newest_log_now());
        let Some(path) = cursor.path.clone() else {
            continue;
        };
        let chunk = module_log::read_new(&path, &mut cursor.offset).unwrap_or_default();
        let round_ended = module_log::take_lines(&mut pending, &chunk).iter().any(|line| line.contains(ROUND_ENDED_LINE));
        if round_ended && hosted_server().is_some_and(|now| now.holding) && current() {
            reload_to_hold(port, &server);
        }
    }
}

// Runs one console line on the running Battlefront's injected module (Kyber's RunCommand); for tests and diagnostics.
pub fn run_console(line: &str) -> Result<(), String> {
    let port = join::interface_port().ok_or_else(|| "No Battlefront with a known Kyber interface port is running.".to_string())?;
    grpc::run_command(port, line)
}

// Appends one line to the temp leave log so a stuck battle exit can be diagnosed after the fact.
fn log_leave(message: &str) {
    use std::io::Write;
    let directory = std::env::temp_dir().join("galactic-conquest");
    if std::fs::create_dir_all(&directory).is_err() {
        return;
    }
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(directory.join("leave-battle.log"))
    {
        let _ = writeln!(file, "[{seconds}] leave_battle: {message}");
    }
}

#[derive(Clone, serde::Serialize)]
pub struct KyberSetupReport {
    pub ok: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub enum KyberErrorCode {
    CliNotFound,
    MaximaMissing,
    AuthFailed,
    StartFailed,
    ModuleInstallFailed,
}

pub struct KyberError {
    pub code: KyberErrorCode,
    pub message: String,
}

impl KyberError {
    // Stable name the window shows for this failure.
    pub fn code_name(&self) -> &'static str {
        match self.code {
            KyberErrorCode::CliNotFound => "cli-not-found",
            KyberErrorCode::MaximaMissing => "maxima-missing",
            KyberErrorCode::AuthFailed => "auth-failed",
            KyberErrorCode::StartFailed => "start-failed",
            KyberErrorCode::ModuleInstallFailed => "module-install-failed",
        }
    }
}

// kyber_cli start_game options. Built only inside the shell: no command takes them from the webview,
// so a page cannot choose the game path, the module, or game arguments.
#[derive(Clone)]
pub struct StartGameOptions {
    pub server_id: Option<String>,
    pub password: Option<String>,
    pub credentials: Option<String>,
    pub game_path: Option<String>,
    pub collection_file: Option<String>,
    pub token: Option<String>,
    pub spectate: bool,
    pub proxy_id: Option<String>,
    pub module_path: Option<String>,
    pub module_branch: Option<String>,
    pub interface_port: Option<String>,
    pub game_data_path: Option<String>,
    pub raw_mods: Option<String>,
    pub game_args: Vec<String>,
    pub skip_updates: bool,
    pub verbose: bool,
    pub debug: bool,
}

impl std::fmt::Debug for StartGameOptions {
    // Password is never shown in debug output.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("StartGameOptions")
            .field("server_id", &self.server_id)
            .field("password", &self.password.as_ref().map(|_| "[redacted]"))
            .field("interface_port", &self.interface_port)
            .field("skip_updates", &self.skip_updates)
            .finish_non_exhaustive()
    }
}

impl Default for StartGameOptions {
    fn default() -> Self {
        Self {
            server_id: None,
            password: None,
            credentials: None,
            game_path: None,
            collection_file: None,
            token: None,
            spectate: false,
            proxy_id: None,
            module_path: None,
            module_branch: None,
            interface_port: None,
            game_data_path: None,
            raw_mods: None,
            game_args: Vec::new(),
            skip_updates: true,
            verbose: false,
            debug: false,
        }
    }
}

// Remembers the app resource folder, where an installed build keeps the Kyber CLI and module.
pub use bundle::set_resource_dir;

// Checks that the CLI bundle exists and installs our Kyber.dll (bundled, or the repo build in debug) where the game loads it.
pub fn load_setup() -> KyberSetupReport {
    match bundle::cli_path().and_then(|_| module::install_ours()) {
        Ok(_) => KyberSetupReport {
            ok: true,
            code: None,
            message: None,
        },
        Err(error) => KyberSetupReport {
            ok: false,
            code: Some(error.code_name().to_string()),
            message: Some(error.message),
        },
    }
}

#[cfg(test)]
mod leave_tests {
    use super::*;

    #[test]
    // Only a loaded game that hosts nothing and is joined to nothing counts as at the menu.
    fn only_a_loaded_game_outside_any_server_is_at_the_menu() {
        assert!(is_at_menu(false, Ok(None), true), "a game at the menu was not seen there");
        assert!(!is_at_menu(false, Ok(Some("server".into())), true), "a joined game was seen at the menu");
        assert!(!is_at_menu(true, Ok(None), true), "a hosting game was seen at the menu");
        assert!(!is_at_menu(false, Ok(None), false), "a game still loading a battle was seen at the menu");
        assert!(!is_at_menu(false, Err("no answer".into()), true), "a game that did not answer was seen at the menu");
    }
}

#[cfg(test)]
mod parked_tests {
    use super::*;
    use crate::mods::ModIdentity;

    // A mod identity.
    fn id(name: &str, version: &str) -> ModIdentity {
        ModIdentity { name: name.into(), version: version.into() }
    }

    #[test]
    // The parked game counts as running the battle's mods only when the set matches, in any order.
    fn the_parked_game_is_reused_only_for_the_same_mod_set() {
        assert!(same_mods(&[id("A", "1"), id("B", "2")], &[id("B", "2"), id("A", "1")]));
        assert!(!same_mods(&[id("A", "1")], &[id("A", "2")]), "a different version reused the parked game");
        assert!(!same_mods(&[id("A", "1")], &[]), "a battle without the parked game's mods reused it");
        remember_parked_mods(&[id("EraLock_OT", "4.7-ioi")]);
        assert!(parked_with(&[id("EraLock_OT", "4.7-ioi")]));
        assert!(!parked_with(&[]));
    }
}