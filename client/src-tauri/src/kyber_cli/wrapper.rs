// Wraps kyber_cli start_game.
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use super::bundle::cli_path;
use super::grpc;
use super::join::{self, apply_password_env, redact_text};
use super::{KyberError, KyberErrorCode, StartGameOptions};

const READY_MARKER: &str = "Kyber started";
const PID_MARKER: &str = "Waiting for Kyber (PID: ";
const HOST_ERROR_MARKERS: &[&str] = &[
    "host-map and host-mode are required",
    "host-name and server-id cannot both be set",
];
const ERROR_MARKERS: &[&str] = &[
    "Login failed:",
    "Kyber Login Error:",
    "Failed to fetch Kyber auth token:",
    "Collection file does not exist",
    "The specified raw-mods file does not exist",
];
const POLL_INTERVAL: Duration = Duration::from_millis(120);

// kyber_cli must outlive the boot: it answers the game's LSX and license requests.
static CLI: Mutex<Option<Child>> = Mutex::new(None);
// Tracks in-flight boot processes so closing the window cancels boot before READY_MARKER arrives.
static BOOT_CLI_PID: AtomicU32 = AtomicU32::new(0);
static PENDING_GAME_PID: AtomicU32 = AtomicU32::new(0);
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

// Marks shutdown so any in-progress or queued Battlefront boot aborts immediately.
pub fn request_shutdown() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    super::auth::cancel_sign_in();
    stop();
}

// True once the main window began closing.
pub fn is_shutting_down() -> bool {
    SHUTTING_DOWN.load(Ordering::SeqCst)
}

// Starts Battlefront through kyber_cli and returns the game process id once Kyber is running.
pub fn start(options: &StartGameOptions) -> Result<u32, KyberError> {
    if is_shutting_down() {
        return Err(KyberError {
            code: KyberErrorCode::StartFailed,
            message: "Application is closing.".to_string(),
        });
    }
    stop();
    super::module_log::watch_new_game();
    let mut options = join::prepare_launch(options);
    if options.module_path.is_none() {
        options.module_path = module_path_arg();
    }
    let log_tag = options.interface_port.as_deref().unwrap_or("default");
    let log_path = log_path(log_tag)?;
    let interface_token = join::new_interface_token().map_err(|message| KyberError {
        code: KyberErrorCode::StartFailed,
        message,
    })?;
    join::remember_interface_token(interface_token.clone());
    let mut child = launch(&options, &interface_token, &log_path)?;
    BOOT_CLI_PID.store(child.id(), Ordering::SeqCst);
    let secret = options.password.clone().unwrap_or_default();
    let background = options.server_id.is_none();
    let result = wait_for_ready(&mut child, &log_path, &secret, background);
    BOOT_CLI_PID.store(0, Ordering::SeqCst);
    if is_shutting_down() {
        let _ = child.kill();
        let _ = child.wait();
        if let Ok(pid) = result {
            kill_pid(pid);
        }
        kill_pending_game();
        return Err(KyberError {
            code: KyberErrorCode::StartFailed,
            message: "Application is closing.".to_string(),
        });
    }
    PENDING_GAME_PID.store(0, Ordering::SeqCst);
    *CLI.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(child);
    result.map_err(|message| KyberError {
        code: KyberErrorCode::StartFailed,
        message,
    })
}

// Battle launched with startServer already set, so the module does not boot the menu.
pub struct HostedGame {
    pub pid: u32,
    pub server_id: String,
}

// Fields for start_game --host-name. The password is not an argument.
pub struct HostedLaunch {
    pub name: String,
    pub map: String,
    pub mode: String,
    pub password: String,
    pub max_players: u32,
    pub ready_timeout: Duration,
    pub raw_mods: Option<String>,
    pub plugin_dir: Option<String>,
}

// Launches Battlefront as the listen server and waits until Kyber has a server id.
pub fn start_hosted(spec: &HostedLaunch) -> Result<HostedGame, KyberError> {
    if is_shutting_down() {
        return Err(KyberError {
            code: KyberErrorCode::StartFailed,
            message: "Application is closing.".to_string(),
        });
    }
    stop();
    super::module_log::watch_new_game();
    let port = join::reserve_port().map_err(|error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: format!("Could not reserve a Kyber interface port: {error}"),
    })?;
    join::remember_interface_port(port);
    let interface_token = join::new_interface_token().map_err(|message| KyberError {
        code: KyberErrorCode::StartFailed,
        message,
    })?;
    join::remember_interface_token(interface_token.clone());
    let port_tag = port.to_string();
    let log_path = log_path(&port_tag)?;
    let mut child = launch_hosted(spec, port, &interface_token, module_path_arg(), &log_path)?;
    BOOT_CLI_PID.store(child.id(), Ordering::SeqCst);
    let result = wait_for_hosted(&mut child, &log_path, port, spec.ready_timeout, &spec.password);
    BOOT_CLI_PID.store(0, Ordering::SeqCst);
    if is_shutting_down() {
        let _ = child.kill();
        let _ = child.wait();
        if let Ok(ref hosted) = result {
            kill_pid(hosted.pid);
        }
        kill_pending_game();
        return Err(KyberError {
            code: KyberErrorCode::StartFailed,
            message: "Application is closing.".to_string(),
        });
    }
    PENDING_GAME_PID.store(0, Ordering::SeqCst);
    *CLI.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(child);
    result.map_err(|message| KyberError {
        code: KyberErrorCode::StartFailed,
        message: redact_text(&message, &spec.password),
    })
}

// Kills the kyber_cli kept alive for the last game plus any in-progress boot or pending game pid.
pub fn stop() {
    let child = CLI.lock().unwrap_or_else(|poison| poison.into_inner()).take();
    if let Some(mut child) = child {
        kill_tree(child.id());
        let _ = child.kill();
        let _ = child.wait();
    }
    let boot_pid = BOOT_CLI_PID.swap(0, Ordering::SeqCst);
    if boot_pid != 0 {
        kill_pid(boot_pid);
    }
    kill_pending_game();
}

// Terminates any Battlefront pid spotted in logs before kyber_cli finished booting.
fn kill_pending_game() {
    let pid = PENDING_GAME_PID.swap(0, Ordering::SeqCst);
    if pid != 0 {
        kill_pid(pid);
    }
}

// Kills a process and everything it started (Origin's maxima-service runs under kyber_cli).
#[cfg(windows)]
fn kill_tree(pid: u32) {
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
fn kill_tree(_pid: u32) {}

// Best-effort process kill by PID on Windows.
#[cfg(windows)]
fn kill_pid(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            TerminateProcess(handle, 1);
            CloseHandle(handle);
        }
    }
}

#[cfg(not(windows))]
fn kill_pid(_pid: u32) {}

// Picks the start_game log file in the temp folder.
// Per-port log path under %TEMP%/galactic-conquest so parallel instances don't clobber each other.
fn log_path(port_tag: &str) -> Result<PathBuf, KyberError> {
    let directory = std::env::temp_dir().join("galactic-conquest");
    fs::create_dir_all(&directory).map_err(|error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: format!("Could not create {}: {error}", directory.display()),
    })?;
    let safe_tag: String = port_tag
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '_' })
        .collect();
    let tag = if safe_tag.is_empty() { "default" } else { safe_tag.as_str() };
    Ok(directory.join(format!("kyber-start_game-{tag}.log")))
}

// Spawns kyber_cli with its output going to a file. A pipe would kill the CLI once we stopped reading it.
fn launch(options: &StartGameOptions, interface_token: &str, log_path: &Path) -> Result<Child, KyberError> {
    let cli = cli_path()?;
    let directory = cli.parent().unwrap_or(Path::new(".")).to_path_buf();
    let start_error = |error: std::io::Error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: format!("Could not start kyber_cli: {error}"),
    };
    let stdout = File::create(log_path).map_err(start_error)?;
    let stderr = stdout.try_clone().map_err(start_error)?;
    let mut command = Command::new(&cli);
    command
        .args(start_game_args(options))
        .current_dir(&directory)
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    // Password and interface token are env vars on this child only. They are never arguments or logged.
    apply_password_env(&mut command, options.password.as_deref());
    join::apply_interface_token_env(&mut command, interface_token);
    let plugin_dir = ensure_local_plugin().map_err(|error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: error,
    })?;
    command.env("KYBER_DEV_PLUGIN_PATH", plugin_dir);
    drop_dev_vars(&mut command);
    hide_window(&mut command);
    command.spawn().map_err(start_error)
}

// Longest a Battlefront boot may take, EA sign-in included, before it is given up.
const BOOT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10 * 60);

// Raised by every kill: a boot that began before the latest kill is no longer wanted.
static BOOT_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// Cancels every boot in flight; each one stops its kyber_cli and game instead of parking them.
pub fn cancel_boots() {
    BOOT_EPOCH.fetch_add(1, Ordering::SeqCst);
}

// The current boot epoch, taken when a boot starts.
pub fn boot_epoch() -> u64 {
    BOOT_EPOCH.load(Ordering::SeqCst)
}

// Why a boot that is still waiting stops: the app is closing, the boot was cancelled, or it took too long.
fn boot_abort(closing: bool, cancelled: bool, waited: std::time::Duration) -> Option<&'static str> {
    if closing {
        Some("Application is closing.")
    } else if cancelled {
        Some("The Battlefront start was cancelled.")
    } else if waited > BOOT_DEADLINE {
        Some("Battlefront did not finish starting in time.")
    } else {
        None
    }
}

// Polls the log until Kyber is running in the game, a known error shows up, the CLI exits, or the boot is cancelled
// or times out (then the CLI tree and any game it started are killed).
fn wait_for_ready(child: &mut Child, log_path: &Path, secret: &str, background: bool) -> Result<u32, String> {
    let epoch = boot_epoch();
    let started = std::time::Instant::now();
    let mut lowered_priority = false;
    loop {
        if let Some(reason) = boot_abort(is_shutting_down(), boot_epoch() != epoch, started.elapsed()) {
            kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            kill_pending_game();
            return Err(reason.to_string());
        }
        let log = fs::read(log_path)
            .map(|bytes| redact_text(&String::from_utf8_lossy(&bytes), secret))
            .unwrap_or_default();
        if let Some(line) = find_error(&log) {
            return Err(with_log(line, log_path));
        }
        if let Some(pid) = parse_pid(&log) {
            PENDING_GAME_PID.store(pid, Ordering::SeqCst);
            if background && !lowered_priority {
                lowered_priority = true;
                set_pid_background_priority(pid);
            }
            if log.contains(READY_MARKER) {
                return Ok(pid);
            }
        }
        if let Ok(Some(status)) = child.try_wait() {
            let message = if log.contains(PID_MARKER) {
                "Battlefront exited before Kyber finished loading."
            } else {
                "kyber_cli exited before Battlefront started."
            };
            return Err(with_log(
                &format!("{message} ({status})\n\n{}", log_tail(&log)),
                log_path,
            ));
        }
        thread::sleep(POLL_INTERVAL);
    }
}

// Builds the kyber_cli argument list for start_game.
fn start_game_args(options: &StartGameOptions) -> Vec<String> {
    let mut args = Vec::new();
    if options.skip_updates {
        args.push("--skip-updates".to_string());
    }
    if options.verbose {
        args.push("--verbose".to_string());
    }
    if options.debug {
        args.push("--debug".to_string());
    }
    args.push("start_game".to_string());
    if options.spectate {
        args.push("--spectate".to_string());
    }
    push_option(&mut args, "--server-id", options.server_id.as_deref());
    push_option(&mut args, "--credentials", options.credentials.as_deref());
    push_option(&mut args, "--game-path", options.game_path.as_deref());
    push_option(&mut args, "--collection-file", options.collection_file.as_deref());
    push_option(&mut args, "--token", options.token.as_deref());
    push_option(&mut args, "--proxy-id", options.proxy_id.as_deref());
    push_option(&mut args, "--module-path", options.module_path.as_deref());
    push_option(&mut args, "--module-branch", options.module_branch.as_deref());
    push_option(&mut args, "--interface-port", options.interface_port.as_deref());
    push_option(&mut args, "--game-data-path", options.game_data_path.as_deref());
    push_option(&mut args, "--raw-mods", options.raw_mods.as_deref());
    for game_arg in &options.game_args {
        args.push("--game-args".to_string());
        args.push(game_arg.clone());
    }
    args
}

// Appends a CLI option when the value is present.
fn push_option(args: &mut Vec<String>, flag: &str, value: Option<&str>) {
    if let Some(value) = value {
        args.push(flag.to_string());
        args.push(value.to_string());
    }
}

// Our filled module folder for --module-path; None leaves kyber_cli on Kyber's shared module.
fn module_path_arg() -> Option<String> {
    super::module::launch_dir().map(|dir| dir.display().to_string())
}

// start_game argv that hosts. The password is applied as an env var by the caller.
fn hosted_args(spec: &HostedLaunch, port: u16, module_path: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "--skip-updates".to_string(),
        "start_game".to_string(),
        "--host-name".to_string(),
        spec.name.clone(),
        "--host-map".to_string(),
        spec.map.clone(),
        "--host-mode".to_string(),
        spec.mode.clone(),
        "--host-max-players".to_string(),
        spec.max_players.to_string(),
        "--interface-port".to_string(),
        port.to_string(),
    ];
    if let Some(path) = &spec.raw_mods {
        args.push("--raw-mods".to_string());
        args.push(path.clone());
    }
    push_option(&mut args, "--module-path", module_path);
    args
}

// KYBER_DEV_PLUGIN_PATH for the game child. A battle dir wins; otherwise the stable local plugin dir.
fn plugin_env(spec: &HostedLaunch) -> Result<(&'static str, String), String> {
    if let Some(dir) = &spec.plugin_dir {
        return Ok(("KYBER_DEV_PLUGIN_PATH", dir.clone()));
    }
    Ok(("KYBER_DEV_PLUGIN_PATH", ensure_local_plugin()?))
}

// Stable folder the parked game and the local battle both use.
pub fn local_plugin_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("BattlefrontGC").join("gc-conquest")
}

// gc-conquest tree to copy from: debug builds prefer the repo, an installed build has its bundled copy.
fn plugin_source_dir() -> Option<PathBuf> {
    let repo = crate::dev_paths::repo_root().map(|root| root.join("kyber-plugin").join("gc-conquest"));
    let bundled = super::bundle::resource_dir().map(|dir| dir.join("kyber-plugin").join("gc-conquest"));
    repo.into_iter().chain(bundled).find(|dir| dir.join("plugin.json").is_file())
}

// Copies the plugin into the stable dir without touching a battle's gc-config.
pub fn ensure_local_plugin() -> Result<String, String> {
    let dest = local_plugin_dir();
    fs::create_dir_all(&dest).map_err(|error| format!("Could not create {}: {error}", dest.display()))?;
    if let Some(source) = plugin_source_dir() {
        copy_plugin_tree(&source, &dest)?;
    }
    if !dest.join("plugin.json").is_file() {
        return Err(format!("gc-conquest plugin.json is missing in {}", dest.display()));
    }
    Ok(dest.to_string_lossy().into_owned())
}

// Copies files and folders, skipping match config the server writes later.
fn copy_plugin_tree(source: &Path, dest: &Path) -> Result<(), String> {
    let skip = ["gc-config.lua", "gc-conquest.json"];
    let entries = fs::read_dir(source).map_err(|error| format!("Could not read {}: {error}", source.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read {}: {error}", source.display()))?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if skip.contains(&name_str.as_ref()) {
            continue;
        }
        let from = entry.path();
        let to = dest.join(&name);
        let file_type = entry.file_type().map_err(|error| format!("Could not read {}: {error}", from.display()))?;
        if file_type.is_dir() {
            fs::create_dir_all(&to).map_err(|error| format!("Could not create {}: {error}", to.display()))?;
            copy_plugin_tree(&from, &to)?;
        } else if file_type.is_file() {
            fs::copy(&from, &to).map_err(|error| format!("Could not copy {} to {}: {error}", from.display(), to.display()))?;
        }
    }
    Ok(())
}

// Spawns start_game --host-name. Stdout goes to a file so the CLI stays alive.
fn launch_hosted(
    spec: &HostedLaunch,
    port: u16,
    interface_token: &str,
    module_path: Option<String>,
    log_path: &Path,
) -> Result<Child, KyberError> {
    let cli = cli_path()?;
    let directory = cli.parent().unwrap_or(Path::new(".")).to_path_buf();
    let start_error = |error: std::io::Error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: format!("Could not start kyber_cli: {error}"),
    };
    let stdout = File::create(log_path).map_err(start_error)?;
    let stderr = stdout.try_clone().map_err(start_error)?;
    let mut command = Command::new(&cli);
    command
        .args(hosted_args(spec, port, module_path.as_deref()))
        .current_dir(&directory)
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    apply_password_env(&mut command, Some(&spec.password));
    join::apply_interface_token_env(&mut command, interface_token);
    let (key, value) = plugin_env(spec).map_err(|error| KyberError {
        code: KyberErrorCode::StartFailed,
        message: error,
    })?;
    command.env(key, value);
    drop_dev_vars(&mut command);
    hide_window(&mut command);
    command.spawn().map_err(start_error)
}

// The GC_ test switches among `names`: the plugin and module read them for cheats and probes.
fn dev_vars(names: impl Iterator<Item = std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    names.filter(|name| name.to_string_lossy().to_ascii_uppercase().starts_with("GC_")).collect()
}

// A release build passes no test switch on to the game, whatever is set in the player's environment.
fn drop_dev_vars(command: &mut Command) {
    if cfg!(debug_assertions) {
        return;
    }
    for name in dev_vars(std::env::vars_os().map(|(name, _)| name)) {
        command.env_remove(name);
    }
}

// Polls until the module registers, the CLI fails, or the battle timeout elapses.
fn wait_for_hosted(
    child: &mut Child,
    log_path: &Path,
    port: u16,
    timeout: Duration,
    secret: &str,
) -> Result<HostedGame, String> {
    let deadline = Instant::now() + timeout;
    let mut pid = None;
    loop {
        if is_shutting_down() {
            let _ = child.kill();
            let _ = child.wait();
            kill_pending_game();
            return Err("Application is closing.".to_string());
        }
        let log = fs::read(log_path)
            .map(|bytes| redact_text(&String::from_utf8_lossy(&bytes), secret))
            .unwrap_or_default();
        if let Some(line) = find_hosted_error(&log) {
            return Err(with_log(line, log_path));
        }
        if pid.is_none() {
            pid = parse_pid(&log);
            if let Some(found) = pid {
                PENDING_GAME_PID.store(found, Ordering::SeqCst);
            }
        }
        if let Some(pid) = pid {
            if let Some(server_id) = grpc::poll_registered_id(port) {
                return Ok(HostedGame { pid, server_id });
            }
        }
        if let Ok(Some(status)) = child.try_wait() {
            let message = if pid.is_some() {
                "Battlefront exited before the Kyber server registered."
            } else {
                "kyber_cli exited before Battlefront started."
            };
            return Err(with_log(
                &format!("{message} ({status})\n\n{}", log_tail(&log)),
                log_path,
            ));
        }
        if Instant::now() >= deadline {
            let message = if pid.is_some() {
                "Battlefront started but did not register a Kyber server."
            } else {
                "Battlefront did not start."
            };
            return Err(with_log(message, log_path));
        }
        thread::sleep(POLL_INTERVAL);
    }
}

// Hides the CLI console on Windows. Other platforms keep the default.
fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

// Lowers a booting background Battlefront's priority so startup does not starve the foreground galaxy map.
fn set_pid_background_priority(pid: u32) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            BELOW_NORMAL_PRIORITY_CLASS, OpenProcess, PROCESS_SET_INFORMATION, SetPriorityClass,
        };
        unsafe {
            let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
            if !handle.is_null() {
                SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS);
                CloseHandle(handle);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

// Host-launch failures plus the shared login failures.
fn find_hosted_error(log: &str) -> Option<&str> {
    find_error(log).or_else(|| {
        log.lines()
            .find(|line| HOST_ERROR_MARKERS.iter().any(|marker| line.contains(marker)))
            .map(str::trim)
    })
}

// Returns the first known failure line kyber_cli logged.
fn find_error(log: &str) -> Option<&str> {
    log.lines()
        .find(|line| ERROR_MARKERS.iter().any(|marker| line.contains(marker)))
        .map(str::trim)
}

// Appends the log location to an error message.
fn with_log(message: &str, log_path: &Path) -> String {
    format!("{message}\n\nFull log: {}", log_path.display())
}

// Pulls the Battlefront process id out of the Kyber log line.
fn parse_pid(text: &str) -> Option<u32> {
    let start = text.find(PID_MARKER)? + PID_MARKER.len();
    let digits: String = text[start..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

// Keeps the last few log lines for error screens.
fn log_tail(log: &str) -> String {
    let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(12);
    lines[start..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    // start_game argv carries the server id and never the password.
    #[test]
    fn start_game_args_omit_the_password() {
        let secret = "super-secret-password";
        let options = StartGameOptions {
            server_id: Some("kyber-server".to_string()),
            password: Some(secret.to_string()),
            interface_port: Some("47123".to_string()),
            skip_updates: true,
            ..StartGameOptions::default()
        };
        let args = start_game_args(&options);
        let rendered = args.join(" ");
        assert!(rendered.contains("start_game"));
        assert!(rendered.contains("--server-id"));
        assert!(rendered.contains("kyber-server"));
        assert!(rendered.contains("--interface-port"));
        assert!(rendered.contains("47123"));
        assert!(!rendered.contains(secret));
        assert!(!rendered.contains("KYBER_SERVER_PASSWORD"));
        let debug = format!("{options:?}");
        assert!(debug.contains("[redacted]"));
        assert!(!debug.contains(secret));
    }

    // Host argv carries the map and never the password.
    #[test]
    fn hosted_args_omit_the_password() {
        let secret = "super-secret-password";
        let spec = HostedLaunch {
            name: "GC Naboo".to_string(),
            map: "Levels/MP/Naboo_01/Naboo_01".to_string(),
            mode: "PlanetaryBattles".to_string(),
            password: secret.to_string(),
            max_players: 40,
            ready_timeout: Duration::from_secs(30),
            raw_mods: Some("C:/mods/raw-mods.json".to_string()),
            plugin_dir: None,
        };
        let rendered = hosted_args(&spec, 47123, None).join(" ");
        assert!(rendered.contains("start_game"));
        assert!(rendered.contains("--host-name"));
        assert!(rendered.contains("GC Naboo"));
        assert!(rendered.contains("--host-map"));
        assert!(rendered.contains("Naboo_01"));
        assert!(rendered.contains("--host-max-players"));
        assert!(rendered.contains("40"));
        assert!(rendered.contains("--interface-port"));
        assert!(rendered.contains("47123"));
        assert!(rendered.contains("--raw-mods"));
        assert!(rendered.contains("raw-mods.json"));
        assert!(!rendered.contains(secret));
        assert!(!rendered.contains("--server-password"));
    }

    // Both launches name our module folder, so kyber_cli injects our module and not Kyber's shared one.
    #[test]
    fn launches_pass_our_module_folder() {
        let folder = "C:\\ProgramData\\GalacticConquest\\KyberModule";
        let options = StartGameOptions { module_path: Some(folder.to_string()), ..StartGameOptions::default() };
        let joined = start_game_args(&options);
        let spec = HostedLaunch {
            name: "GC".to_string(),
            map: "Levels/MP/Hoth_01/Hoth_01".to_string(),
            mode: "PlanetaryBattles".to_string(),
            password: "pw".to_string(),
            max_players: 8,
            ready_timeout: Duration::from_secs(30),
            raw_mods: None,
            plugin_dir: None,
        };
        let hosted = hosted_args(&spec, 47123, Some(folder));
        for args in [joined, hosted] {
            let at = args.iter().position(|arg| arg == "--module-path").expect("no --module-path");
            assert_eq!(args[at + 1], folder);
        }
    }

    // Plugin dir is env-only; host argv stays the same.
    #[test]
    fn hosted_args_unchanged_when_plugin_dir_set() {
        let fields = || HostedLaunch {
            name: "GC".to_string(),
            map: "Levels/MP/Hoth_01/Hoth_01".to_string(),
            mode: "PlanetaryBattles".to_string(),
            password: "pw".to_string(),
            max_players: 8,
            ready_timeout: Duration::from_secs(30),
            raw_mods: None,
            plugin_dir: None,
        };
        let without = fields();
        let with_plugin = HostedLaunch {
            plugin_dir: Some("C:/plugins/gc-conquest".to_string()),
            ..fields()
        };
        assert_eq!(hosted_args(&without, 47123, None), hosted_args(&with_plugin, 47123, None));
    }

    // Staged plugin directory becomes KYBER_DEV_PLUGIN_PATH on the child.
    #[test]
    fn plugin_env_sets_kyber_dev_plugin_path() {
        let spec = HostedLaunch {
            name: "GC".to_string(),
            map: "Levels/MP/Hoth_01/Hoth_01".to_string(),
            mode: "PlanetaryBattles".to_string(),
            password: "pw".to_string(),
            max_players: 8,
            ready_timeout: Duration::from_secs(30),
            raw_mods: None,
            plugin_dir: Some("C:/plugins/gc-conquest".to_string()),
        };
        assert_eq!(
            plugin_env(&spec).expect("dir"),
            ("KYBER_DEV_PLUGIN_PATH", "C:/plugins/gc-conquest".to_string())
        );
    }

    // Match config in the destination is left in place.
    #[test]
    fn copy_plugin_tree_skips_match_config() {
        let source = plugin_source_dir().expect("gc-conquest source");
        let dest = std::env::temp_dir().join(format!("gc-plugin-copy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dest);
        fs::create_dir_all(dest.join("server")).unwrap();
        fs::write(dest.join("server").join("gc-config.lua"), "return { kept = true }\n").unwrap();
        copy_plugin_tree(&source, &dest).unwrap();
        assert!(dest.join("plugin.json").is_file());
        assert_eq!(
            fs::read_to_string(dest.join("server").join("gc-config.lua")).unwrap(),
            "return { kept = true }\n"
        );
        let _ = fs::remove_dir_all(&dest);
    }
}

#[cfg(test)]
mod boot_tests {
    use super::*;

    #[test]
    // A boot stops when the app closes, when a kill cancelled it, or when it runs past the deadline.
    fn a_boot_stops_on_close_cancel_or_deadline() {
        let soon = std::time::Duration::from_secs(1);
        assert_eq!(boot_abort(false, false, soon), None);
        assert!(boot_abort(true, false, soon).is_some());
        assert!(boot_abort(false, true, soon).is_some(), "a kill during the boot did not cancel it");
        assert!(boot_abort(false, false, BOOT_DEADLINE + soon).is_some(), "a boot that never finishes waits forever");
    }

    #[test]
    // Every GC_ switch is picked for removal, in any case; other variables stay.
    fn dev_vars_are_the_gc_prefixed_names() {
        let names = ["GC_DEV", "gc_bot_bp", "PATH", "KYBER_DEV_PLUGIN_PATH", "MAGC_X"].map(std::ffi::OsString::from);
        assert_eq!(dev_vars(names.into_iter()), ["GC_DEV", "gc_bot_bp"].map(std::ffi::OsString::from));
    }

    #[test]
    // Cancelling raises the epoch every boot compares against.
    fn cancelling_moves_the_boot_epoch() {
        let before = boot_epoch();
        cancel_boots();
        assert_ne!(boot_epoch(), before);
    }
}