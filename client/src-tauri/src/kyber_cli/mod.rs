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
/// keeps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HostedServer {
    pub password: String,
    pub max_players: u32,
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

// Tells a running Battlefront session to leave the active server and return to the FrontEnd menu, and stops any
// bot fill still feeding that server. A game whose mods cannot load the menu stays on its server instead (the menu
// would crash it); the next battle moves that server to its map with Kyber.LoadLevel. A game that is not running
// has nothing to leave.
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
        return Ok(());
    }
    match grpc::leave_server(port) {
        Ok(()) => {
            module_log::expect_level_change();
            log_leave(&format!("Kyber.LeaveServer sent on port {port}"));
            Ok(())
        }
        Err(error) => {
            log_leave(&format!("Kyber.LeaveServer failed on port {port}: {error}"));
            Err(format!("Battlefront did not leave the battle server: {error}"))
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