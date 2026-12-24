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
// This PC's own load list as the map last gave it: the campaign's mods plus the player's client-side ones.
static OWN_MODS: std::sync::Mutex<Vec<crate::mods::ModIdentity>> = std::sync::Mutex::new(Vec::new());
// True while the game sits parked at the menu between matches (never during an active battle).
static PARKED_IDLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
// True while WorldRender.Enable 0 and the parked FPS cap have been applied to the game.
static PARKED_THROTTLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
// Serializes throttle toggles so an unthrottle cannot race ahead of a slow throttle RPC.
static THROTTLE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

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
    PARKED_THROTTLED.store(false, std::sync::atomic::Ordering::SeqCst);
}

// Keeps this PC's own load list for the battles it hosts.
pub fn set_own_mods(mods: Vec<crate::mods::ModIdentity>) {
    *OWN_MODS.lock().unwrap_or_else(|poison| poison.into_inner()) = mods;
}

// The load list `set_own_mods` last kept.
fn own_mods() -> Vec<crate::mods::ModIdentity> {
    OWN_MODS.lock().unwrap_or_else(|poison| poison.into_inner()).clone()
}

// Marks whether Battlefront is parked idle at the menu (safe to throttle when minimized).
pub fn set_parked_idle(idle: bool) {
    PARKED_IDLE.store(idle, std::sync::atomic::Ordering::SeqCst);
}

// True while Battlefront is parked at the menu and not in or entering a battle.
pub fn is_parked_idle() -> bool {
    PARKED_IDLE.load(std::sync::atomic::Ordering::SeqCst)
}

// Suspends or restores Frostbite's 3D world renderer and FPS cap via Kyber's direct in-memory toggle
// so a parked, minimized Battlefront cannot spin at 100% GPU via DXGI_STATUS_OCCLUDED and always restores cleanly.
pub fn set_parked_throttle(throttled: bool) -> bool {
    let _guard = THROTTLE_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
    let was = PARKED_THROTTLED.load(std::sync::atomic::Ordering::SeqCst);
    if throttled && !is_parked_idle() {
        return false;
    }
    #[cfg(windows)]
    if throttled && crate::bf2_window::in_front() {
        return false;
    }
    if !throttled && !was {
        return true;
    }
    let Some(port) = join::interface_port() else {
        if !throttled {
            PARKED_THROTTLED.store(false, std::sync::atomic::Ordering::SeqCst);
        }
        return !throttled;
    };
    if !join::port_open(port) {
        if !throttled {
            PARKED_THROTTLED.store(false, std::sync::atomic::Ordering::SeqCst);
        }
        return !throttled;
    }
    let cmd = if throttled {
        "Kyber.SetParkedThrottle 1"
    } else {
        "Kyber.SetParkedThrottle 0"
    };
    if let Err(error) = grpc::run_command(port, cmd) {
        crate::app_log::info("bf2", &format!("parked throttle ({throttled}) {cmd} skipped: {error}"));
        return false;
    }
    PARKED_THROTTLED.store(throttled, std::sync::atomic::Ordering::SeqCst);
    crate::app_log::info(
        "bf2",
        if throttled {
            "throttled parked Battlefront (Kyber.SetParkedThrottle 1)"
        } else {
            "restored parked Battlefront (Kyber.SetParkedThrottle 0)"
        },
    );
    true
}

// Applies parked throttling on a worker thread so WinEvent hooks and UI commands never block on gRPC.
// Waits until FrontEnd finishes loading before pacing GameRenderer::Render so the loading screen stays fast
// (BELOW_NORMAL_PRIORITY_CLASS keeps the Galaxy Map smooth during boot, when BF2 GPU usage is ~0%).
pub fn set_parked_throttle_async(throttled: bool) {
    if !throttled {
        std::thread::spawn(|| {
            set_parked_throttle(false);
        });
        return;
    }
    let epoch = boot_epoch();
    std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + MENU_LOAD_TIMEOUT;
        while is_parked_idle() && !is_shutting_down() && boot_epoch() == epoch {
            let port_ready = join::interface_port().is_some_and(join::port_open);
            let loaded = module_log::is_level_loaded();
            if port_ready && loaded {
                if set_parked_throttle(true) {
                    return;
                }
            }
            if std::time::Instant::now() >= deadline {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    });
}

/// The server the running Battlefront hosts: the password, player cap, and latest map/mode, which a level
/// change updates while keeping the same server id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HostedServer {
    pub password: String,
    pub max_players: u32,
    pub map: String,
    pub mode: String,
}

static HOSTED: std::sync::Mutex<Option<HostedServer>> = std::sync::Mutex::new(None);
// Raised whenever a new battle starts or a game closes so any deferred hold reload aborts.
static HOLD_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// Cancels any deferred idle-hold reload before a battle starts.
pub(crate) fn cancel_hold() {
    HOLD_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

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

// Moves a host's running battle server to an idle hold on its last map so it keeps its server id and connected
// joiners between battles without sitting at end-of-round.
pub fn hold_on_server() -> Result<(), String> {
    set_parked_idle(true);
    bots::begin();
    let epoch = HOLD_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let boot = boot_epoch();
    let Some(hosted) = hosted_server() else {
        log_leave("idle hold skipped: no hosted server recorded");
        return Ok(());
    };
    let Some(port) = join::interface_port() else {
        log_leave("idle hold skipped: no remembered Kyber interface port");
        return Ok(());
    };
    if !join::port_open(port) || grpc::poll_registered_id(port).is_none() {
        log_leave(&format!("idle hold skipped: server on port {port} is no longer live"));
        return Ok(());
    }
    let command = listen::load_level_command(&hosted.map, &hosted.mode)?;
    if module_log::is_level_loaded() {
        module_log::expect_level_change();
        grpc::run_command(port, &command)?;
        log_leave(&format!("idle hold {command} sent on port {port}"));
        return Ok(());
    }
    // A surrender mid-load waits until the active load finishes before switching into the idle hold.
    std::thread::spawn(move || {
        if module_log::wait_until_loaded(port, MENU_LOAD_TIMEOUT).is_err() {
            return;
        }
        let _boot_guard = lock_boot();
        if HOLD_EPOCH.load(std::sync::atomic::Ordering::SeqCst) != epoch || is_shutting_down() || boot_epoch() != boot {
            return;
        }
        if !join::port_open(port) || grpc::poll_registered_id(port).is_none() {
            return;
        }
        module_log::expect_level_change();
        match grpc::run_command(port, &command) {
            Ok(()) => log_leave(&format!("deferred idle hold {command} sent on port {port}")),
            Err(error) => log_leave(&format!("deferred idle hold failed on port {port}: {error}")),
        }
    });
    Ok(())
}

// Tells a running Battlefront session to leave the active server and return to the FrontEnd menu (a mid-battle leave
// or test disconnect), and stops any bot fill still feeding that server. A game that is not running, or sits at the
// menu, has nothing to leave.
pub fn leave_battle() -> Result<(), String> {
    cancel_hold();
    set_parked_idle(true);
    bots::begin();
    let Some(port) = join::interface_port() else {
        log_leave("skipped: no remembered Kyber interface port");
        return Ok(());
    };
    if !join::port_open(port) {
        log_leave(&format!("skipped: interface port {port} is closed"));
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