//! Spawns and supervises the Rust gc-master server for self-hosted hosts.
//!
//! The config goes to gc-master as the first JSON value on its stdin, and stdin stays open: closing it
//! asks gc-master to save, stop its battle, and exit. Only a master that does not exit in time is killed.
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// Event sent to the main window when the master server exits on its own (a crash or an outside kill), never
/// for a stop the app asked for.
pub const EXITED_EVENT: &str = "master-server-exited";

/// The `event` of the ready line gc-master prints.
const READY_EVENT: &str = "ready";
/// How long gc-master may take to print its ready line.
const START_TIMEOUT: Duration = Duration::from_secs(90);
/// How often the log and the child are checked.
const POLL_INTERVAL: Duration = Duration::from_millis(250);
/// Log lines shown in a start error.
const LOG_TAIL_LINES: usize = 12;
/// How long a master whose stdin closed may take to save and stop its battle before it is killed.
/// gc-master gives itself a little less, so it normally exits on its own.
const STOP_GRACE: Duration = Duration::from_secs(5);
/// Folder under the app's local data that holds every hosted campaign's server data.
pub(crate) const MASTER_DATA_FOLDER: &str = "master-data";

/// Successful start payload returned to the webview.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterServerInfo {
    pub port: u16,
    pub public_address: String,
    pub join_code: String,
    #[serde(rename = "matchID")]
    pub match_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub local_origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cert_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bind_host: Option<String>,
}

/// Running-state snapshot for `master_server_status`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterServerStatus {
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<MasterServerInfo>,
}

/// The running master: its process, whose stdin stays open until stop, and its ready facts.
struct Session {
    child: Child,
    info: MasterServerInfo,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static BATTLE_SHELL: Mutex<Option<crate::kyber_cli::ShellHost>> = Mutex::new(None);

/// How gc-master reaches this session's battle shell: its URL, its bearer token, and the plugin folder
/// it stages into, which is the only one the shell accepts.
struct ShellLink {
    url: String,
    token: String,
    plugin_dir: String,
}

/// Starts the master server with JSON config on stdin; replaces any prior instance.
pub fn start(app: &AppHandle, config_json: String) -> Result<MasterServerInfo, String> {
    stop_internal(app);
    let plugin_dir = crate::kyber_cli::ensure_local_plugin()?;
    let app_for_game = app.clone();
    let profile = app.state::<crate::instance::Profile>().inner().clone();
    let shell = crate::kyber_cli::ShellHost::spawn(Path::new(&plugin_dir), profile, move |pid| {
        track_launched_game(&app_for_game, pid)
    })?;
    let link = ShellLink {
        url: format!("http://127.0.0.1:{}", shell.port()),
        token: shell.token().to_string(),
        plugin_dir,
    };
    *shell_lock() = Some(shell);
    let paths = or_stop_shell(resolve_runtime_paths(app.path().resource_dir().ok().map(|dir| crate::plain_path::plain(&dir))))?;
    let data_dir = or_stop_shell(master_data_dir(app, &config_json))?;
    let log_path = or_stop_shell(log_path())?;
    let galaxies_dir = crate::galaxies::user_galaxies_dir(app).ok();
    let mut child = or_stop_shell(spawn_server(
        &paths,
        &data_dir,
        &config_json,
        &log_path,
        &link,
        galaxies_dir.as_deref(),
    ))?;
    let info = or_stop_shell(wait_for_ready(&mut child, &log_path))?;
    let pid = child.id();
    spawn_exit_watcher(app.clone(), pid);
    *lock() = Some(Session { child, info: info.clone() });
    Ok(info)
}

/// Records the Battlefront process this battle launched so the map can raise it.
fn track_launched_game(app: &AppHandle, pid: u32) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::game_session::begin(app, pid)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, pid);
        Ok(())
    }
}

/// Stops the master server if it is running.
pub fn stop(app: &AppHandle) {
    stop_internal(app);
}

/// Returns whether the master server child is still alive.
pub fn status() -> MasterServerStatus {
    let mut guard = lock();
    let Some(session) = guard.as_mut() else {
        return MasterServerStatus {
            running: false,
            pid: None,
            info: None,
        };
    };
    match session.child.try_wait() {
        Ok(Some(_)) => {
            guard.take();
            MasterServerStatus {
                running: false,
                pid: None,
                info: None,
            }
        }
        Ok(None) => MasterServerStatus {
            running: true,
            pid: Some(session.child.id()),
            info: Some(session.info.clone()),
        },
        Err(_) => MasterServerStatus {
            running: false,
            pid: None,
            info: None,
        },
    }
}

/// Build-freshness comparison for `master_server_build_freshness`: whether the already-running host
/// process is older than the gc-master binary now on disk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildFreshness {
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_built_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_built_at: Option<i64>,
    /// True only when both timestamps are known and disk is strictly newer than what is running.
    pub stale: bool,
}

/// Compares the running host's reported build against what is on disk right now. Not running, or
/// either timestamp unknown, is never reported stale.
pub async fn build_freshness(app: &AppHandle) -> BuildFreshness {
    let origin = {
        let guard = lock();
        guard
            .as_ref()
            .map(|session| session.info.local_origin.clone())
    };
    let Some(origin) = origin.filter(|o| !o.is_empty()) else {
        return BuildFreshness {
            running: false,
            running_built_at: None,
            disk_built_at: None,
            stale: false,
        };
    };

    let running_built_at = fetch_running_built_at(&origin).await;
    let disk_built_at = read_disk_built_at(app.path().resource_dir().ok().map(|dir| crate::plain_path::plain(&dir)).as_ref());
    let stale = match (running_built_at, disk_built_at) {
        (Some(running), Some(disk)) => disk > running,
        _ => false,
    };
    BuildFreshness {
        running: true,
        running_built_at,
        disk_built_at,
        stale,
    }
}

/// GETs `/v1/health` on the already-running local host and reads its reported `builtAt`.
async fn fetch_running_built_at(origin: &str) -> Option<i64> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Health {
        #[serde(default)]
        built_at: Option<i64>,
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?;
    let body = client
        .get(format!("{origin}/v1/health"))
        .send()
        .await
        .ok()?
        .json::<Health>()
        .await
        .ok()?;
    body.built_at
}

/// The modification time (ms since the epoch) of the gc-master binary that would be launched now.
fn read_disk_built_at(resource_dir: Option<&PathBuf>) -> Option<i64> {
    let modified = fs::metadata(resolve_server_binary(resource_dir).ok()?).ok()?.modified().ok()?;
    let millis = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    i64::try_from(millis).ok()
}

/// App exit: stops the master server without emitting events, then the battle listener it used.
pub fn shutdown() {
    crate::tls_proxy::shutdown_all();
    if let Some(mut session) = lock().take() {
        stop_child(&mut session.child);
    }
    stop_shell();
}

/// Stores the loopback origin after the TLS proxy is up.
pub fn publish_info(info: MasterServerInfo) {
    if let Some(session) = lock().as_mut() {
        session.info = info;
    }
}

/// The gc-master binary and the folder holding its built-in galaxies and factions.
struct RuntimePaths {
    binary: PathBuf,
    content_dir: PathBuf,
}

/// Stops the master gracefully, then the battle listener it reports to. Emits no [`EXITED_EVENT`]: the app
/// asked for this stop, so it is not a lost campaign. The listener stops last so the master can still stop its
/// battle through it.
fn stop_internal(app: &AppHandle) {
    crate::eos::host_close();
    crate::direct_reach::close_later(app);
    crate::tls_proxy::shutdown_all();
    let session = lock().take();
    if let Some(mut session) = session {
        stop_child(&mut session.child);
    }
    stop_shell();
}

/// Closes the master's stdin to ask it to stop, waits up to [`STOP_GRACE`], then kills it if it is
/// still running.
fn stop_child(child: &mut Child) {
    drop(child.stdin.take());
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(POLL_INTERVAL),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The running session, surviving a panicked holder.
fn lock() -> MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// The listen-server listener for this desktop session.
fn shell_lock() -> MutexGuard<'static, Option<crate::kyber_cli::ShellHost>> {
    BATTLE_SHELL.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Closes the loopback battle listener.
fn stop_shell() {
    if let Some(mut shell) = shell_lock().take() {
        shell.shutdown();
    }
}

/// Drops the battle listener when master startup fails.
fn or_stop_shell<T>(result: Result<T, String>) -> Result<T, String> {
    if result.is_err() {
        stop_shell();
    }
    result
}

/// The master log file in the temp folder, creating its folder.
fn log_path() -> Result<PathBuf, String> {
    let directory = std::env::temp_dir().join("galactic-conquest");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Could not create {}: {error}", directory.display()))?;
    Ok(directory.join("master-server.log"))
}

/// Where gc-master keeps this campaign's saves, host auth and certificate: the app's own local data folder (per
/// Windows user and per test instance), never the install folder, which an upgrade or uninstall may replace.
fn master_data_dir(app: &AppHandle, config_json: &str) -> Result<PathBuf, String> {
    let local = app.path().app_local_data_dir().map_err(|error| format!("Could not find the app data folder: {error}"))?;
    Ok(data_dir_under(&local.join(MASTER_DATA_FOLDER), config_json))
}

/// The config's `dataDir` placed under `root` when relative, so each campaign keeps its own folder (and its own
/// host auth) instead of every campaign sharing `root`.
fn data_dir_under(root: &Path, config_json: &str) -> PathBuf {
    let configured = serde_json::from_str::<serde_json::Value>(config_json)
        .ok()
        .and_then(|config| config.get("dataDir").and_then(serde_json::Value::as_str).map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("data"));
    if configured.is_absolute() {
        return configured;
    }
    let relative: PathBuf = configured.components().filter(|part| matches!(part, std::path::Component::Normal(_))).collect();
    root.join(relative)
}

/// The gc-master binary and content folder to run.
fn resolve_runtime_paths(resource_dir: Option<PathBuf>) -> Result<RuntimePaths, String> {
    let binary = resolve_server_binary(resource_dir.as_ref())?;
    let content_dir = resolve_content_dir(resource_dir.as_ref());
    Ok(RuntimePaths { binary, content_dir })
}

/// Prefers the repo's freshest `target/{debug,release}/gc-master` during debug development, and the
/// bundled `resources/server/bin/gc-master` in packaged builds.
pub fn resolve_server_binary(resource_dir: Option<&PathBuf>) -> Result<PathBuf, String> {
    if let Some(dev) = newest_dev_binary() {
        return Ok(dev);
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("server").join("bin").join(binary_file_name());
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    Err("Master server binary not found. Reinstall the app, or in the repo run `cargo build -p gc-master`.".to_string())
}

/// The most recently built repo gc-master, debug or release; none in a release build.
fn newest_dev_binary() -> Option<PathBuf> {
    let target = crate::dev_paths::repo_root()?.join("target");
    let built = ["debug", "release"]
        .into_iter()
        .map(|profile| target.join(profile).join(binary_file_name()))
        .filter_map(|path| fs::metadata(&path).and_then(|meta| meta.modified()).ok().map(|at| (at, path)));
    newest_trusted(built, std::time::SystemTime::now())
}

/// The newest file by time, where a time after `now` (an OneDrive sync artifact, not a fresh build) ranks below any real one.
fn newest_trusted(files: impl Iterator<Item = (std::time::SystemTime, PathBuf)>, now: std::time::SystemTime) -> Option<PathBuf> {
    files.max_by_key(|(at, _)| (*at <= now, *at)).map(|(_, path)| path)
}

/// The repo's `content/` folder during debug development, so edits there apply without re-staging and
/// files removed from it never linger (Tauri's copy into `target/debug` adds but never deletes);
/// the bundled `resources/server` in packaged builds.
fn resolve_content_dir(resource_dir: Option<&PathBuf>) -> PathBuf {
    let repo = crate::dev_paths::repo_root().map(|root| root.join("content"));
    if let Some(repo) = repo.as_ref().filter(|dir| holds_content(dir)) {
        return repo.clone();
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("server");
        if holds_content(&bundled) {
            return bundled;
        }
    }
    repo.unwrap_or_else(|| PathBuf::from("content"))
}

/// True when `dir` has both a galaxies and a factions folder.
fn holds_content(dir: &Path) -> bool {
    dir.join("galaxies").is_dir() && dir.join("factions").is_dir()
}

/// The gc-master file name on this platform.
fn binary_file_name() -> &'static str {
    if cfg!(windows) {
        "gc-master.exe"
    } else {
        "gc-master"
    }
}

/// Starts gc-master with its config on stdin, logging to `log_path`; stdin stays open for the stop.
fn spawn_server(
    paths: &RuntimePaths,
    data_dir: &Path,
    config_json: &str,
    log_path: &Path,
    shell: &ShellLink,
    galaxies_dir: Option<&Path>,
) -> Result<Child, String> {
    let stdout = File::create(log_path)
        .map_err(|error| format!("Could not open master server log: {error}"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|error| format!("Could not open master server log: {error}"))?;
    let mut command = Command::new(&paths.binary);
    command
        .args(["--config", "-"])
        .current_dir(paths.binary.parent().unwrap_or(Path::new(".")))
        .env("GC_CONTENT_DIR", &paths.content_dir)
        .env("GC_DATA_DIR", data_dir)
        .stdin(Stdio::piped())
        .stdout(stdout)
        .stderr(stderr)
        .env("GC_SHELL_BATTLE_URL", &shell.url)
        .env("GC_SHELL_TOKEN", &shell.token)
        .env("GC_LOCAL_PLUGIN_DIR", &shell.plugin_dir);
    if let Some(bundled) = crate::mods::resolve_bundled_mods_dir() {
        command.env("GC_BUNDLED_MODS_DIR", bundled);
    }
    if let Some(dir) = galaxies_dir {
        command.env("GC_GALAXIES_DIR", dir);
    }
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the master server ({error})."))?;
    if let Some(stdin) = child.stdin.as_mut() {
        let sent = stdin.write_all(config_json.as_bytes()).and_then(|()| stdin.flush());
        if let Err(error) = sent {
            let _ = child.kill();
            return Err(format!("Could not send master server config: {error}"));
        }
    }
    Ok(child)
}

/// Waits for the ready line, failing when the master exits first or takes too long.
fn wait_for_ready(child: &mut Child, log_path: &Path) -> Result<MasterServerInfo, String> {
    let deadline = Instant::now() + START_TIMEOUT;
    loop {
        if Instant::now() >= deadline {
            let _ = child.kill();
            return Err(timeout_error(log_path));
        }
        let log = read_log(log_path);
        if let Some(info) = parse_ready_line(&log) {
            return Ok(info);
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(start_failed_error(status.code(), log_path, &log));
        }
        thread::sleep(POLL_INTERVAL);
    }
}

/// The whole log so far, or empty when it cannot be read.
fn read_log(log_path: &Path) -> String {
    fs::read(log_path)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

/// Parses the first stdout JSON line with `"event":"ready"`.
pub fn parse_ready_line(log: &str) -> Option<MasterServerInfo> {
    for line in log.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        if value.get("event").and_then(|v| v.as_str()) != Some(READY_EVENT) {
            continue;
        }
        let port = value.get("port")?.as_u64()? as u16;
        let public_address = value.get("publicAddress")?.as_str()?.to_string();
        let join_code = value.get("joinCode")?.as_str()?.to_string();
        let match_id = value.get("matchID")?.as_str()?.to_string();
        let cert_fingerprint = value
            .get("certFingerprint")
            .and_then(|v| v.as_str())
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        let bind_host = value
            .get("bindHost")
            .and_then(|v| v.as_str())
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        return Some(MasterServerInfo {
            port,
            public_address,
            join_code,
            match_id,
            local_origin: String::new(),
            cert_fingerprint,
            bind_host,
        });
    }
    None
}

/// Redacts common secret fields before showing log tails in errors.
pub fn redact_secrets(text: &str) -> String {
    let mut out = text.to_string();
    for key in [
        "bootstrapToken",
        "joinPassword",
        "password",
        "credentials",
        "token",
        "sessionKey",
    ] {
        out = redact_json_string_field(&out, key);
    }
    out
}

/// Replaces the value of every `"key": "..."` string field (any spacing around the colon, escapes inside the value)
/// with `[redacted]`.
fn redact_json_string_field(text: &str, key: &str) -> String {
    let name = format!("\"{key}\"");
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(&name) {
        let after_name = start + name.len();
        let tail = &rest[after_name..];
        let after_colon = tail.trim_start().strip_prefix(':').map(str::trim_start);
        let Some(value) = after_colon.and_then(|value| value.strip_prefix('"')) else {
            result.push_str(&rest[..after_name]);
            rest = tail;
            continue;
        };
        let value_start = rest.len() - value.len();
        result.push_str(&rest[..value_start]);
        let mut escaped = false;
        let end = value.char_indices().find(|(_, ch)| {
            let closes = *ch == '"' && !escaped;
            escaped = *ch == '\\' && !escaped;
            closes
        });
        result.push_str("[redacted]");
        match end {
            Some((at, _)) => rest = &value[at..],
            None => return result,
        }
    }
    result.push_str(rest);
    result
}

/// The last non-empty log lines, redacted.
fn log_tail(log: &str) -> String {
    let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(LOG_TAIL_LINES);
    redact_secrets(&lines[start..].join("\n"))
}

/// The error for a master that never printed its ready line.
fn timeout_error(log_path: &Path) -> String {
    let log = read_log(log_path);
    format!(
        "Master server did not become ready within {}s.\n\n{}",
        START_TIMEOUT.as_secs(),
        with_log_tail(&log, log_path)
    )
}

/// The error for a master that exited before it was ready.
fn start_failed_error(exit_code: Option<i32>, log_path: &Path, log: &str) -> String {
    format!(
        "Master server exited before ready (code={}).\n\n{}",
        exit_code
            .map(|c| c.to_string())
            .unwrap_or_else(|| "?".to_string()),
        with_log_tail(log, log_path)
    )
}

/// The log tail and where the full log is.
fn with_log_tail(log: &str, log_path: &Path) -> String {
    format!(
        "{}\n\nFull log: {}",
        log_tail(log),
        log_path.display()
    )
}

/// Keeps the master from opening a console window on Windows.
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

/// Emits [`EXITED_EVENT`] when the master with `pid` exits on its own.
fn spawn_exit_watcher(app: AppHandle, pid: u32) {
    thread::spawn(move || {
        loop {
            thread::sleep(POLL_INTERVAL);
            let exit = {
                let mut guard = lock();
                let Some(session) = guard.as_mut() else {
                    return;
                };
                if session.child.id() != pid {
                    return;
                }
                match session.child.try_wait() {
                    Ok(Some(status)) => {
                        guard.take();
                        Some(status.code())
                    }
                    Ok(None) => None,
                    Err(_) => {
                        guard.take();
                        None
                    }
                }
            };
            if let Some(code) = exit {
                let _ = app.emit_to("main", EXITED_EVENT, code);
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ready_line_reads_the_loopback_ready_line() {
        let line = r#"{"event":"ready","port":8000,"publicAddress":"127.0.0.1:8000","joinCode":"127.0.0.1:8000/abc","matchID":"abc","hostRegistered":false}"#;
        let info = parse_ready_line(line).expect("ready");
        assert_eq!(info.port, 8000);
        assert_eq!(info.match_id, "abc");
        assert!(info.cert_fingerprint.is_none());
    }

    #[test]
    fn parse_ready_line_reads_the_certificate_pin() {
        let line = r#"{"event":"ready","port":8000,"publicAddress":"192.168.1.20:8000","joinCode":"192.168.1.20:8000/abc#aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","matchID":"abc","certFingerprint":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bindHost":"0.0.0.0"}"#;
        let info = parse_ready_line(line).expect("ready");
        assert_eq!(
            info.cert_fingerprint.as_deref(),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );
        assert_eq!(info.bind_host.as_deref(), Some("0.0.0.0"));
    }

    #[test]
    fn data_dir_under_keeps_each_campaign_apart() {
        let root = Path::new("C:/local/master-data");
        let config = r#"{"dataDir":"./data/campaigns/abc"}"#;
        assert_eq!(data_dir_under(root, config), root.join("data").join("campaigns").join("abc"));
    }

    #[test]
    fn data_dir_under_defaults_and_keeps_absolute_paths() {
        let root = Path::new("C:/local/master-data");
        assert_eq!(data_dir_under(root, "{}"), root.join("data"));
        let absolute = std::env::temp_dir().join("gc-abs");
        let config = serde_json::json!({ "dataDir": absolute }).to_string();
        assert_eq!(data_dir_under(root, &config), absolute);
    }

    #[test]
    fn parse_ready_line_ignores_other_json() {
        let log = "[info] noise\n{\"event\":\"other\"}\n";
        assert!(parse_ready_line(log).is_none());
    }

    #[test]
    /// A stray line that starts with `{` but is not JSON does not end the scan before the ready line.
    fn parse_ready_line_skips_a_broken_json_line_before_the_ready_line() {
        let log = "{oops\n{\"event\":\"ready\",\"port\":8000,\"publicAddress\":\"a:1\",\"joinCode\":\"a:1/x\",\"matchID\":\"x\"}\n";
        assert!(parse_ready_line(log).is_some(), "a broken line hid the ready line");
    }

    #[test]
    /// A relative dataDir that climbs with `..` stays under the root.
    fn data_dir_under_keeps_parent_steps_inside_the_root() {
        let root = Path::new("C:/local/master-data");
        let placed = data_dir_under(root, r#"{"dataDir":"../../Windows/x"}"#);
        assert!(placed.starts_with(root) && !placed.components().any(|part| matches!(part, std::path::Component::ParentDir)), "escaped the root: {}", placed.display());
    }

    #[test]
    /// An escaped quote inside a secret does not end the redaction early.
    fn redact_secrets_masks_a_value_with_an_escaped_quote() {
        let redacted = redact_secrets(r#"{"password":"a\"bcSECRET","ok":true}"#);
        assert!(!redacted.contains("SECRET"), "leaked after an escaped quote: {redacted}");
    }

    #[test]
    /// A secret field written with a space after the colon is redacted too.
    fn redact_secrets_masks_a_value_after_a_spaced_colon() {
        let redacted = redact_secrets(r#"{"password": "hunter2"}"#);
        assert!(!redacted.contains("hunter2"), "missed a spaced field: {redacted}");
    }

    #[test]
    fn redact_secrets_masks_json_fields() {
        let raw = r#"{"bootstrapToken":"abc","joinPassword":"pw","ok":true}"#;
        let redacted = redact_secrets(raw);
        assert!(!redacted.contains("\"abc\""));
        assert!(redacted.contains("[redacted]"));
    }

    #[test]
    fn read_disk_built_at_reads_the_binary_time_when_built() {
        if newest_dev_binary().is_some() {
            assert!(read_disk_built_at(None).is_some());
        }
    }

    #[test]
    /// A stale binary dated in the future loses to a real newer build, and wins only when nothing else is there.
    fn newest_trusted_ranks_future_times_last() {
        let now = std::time::UNIX_EPOCH + Duration::from_secs(1_000);
        let debug = (now - Duration::from_secs(10), PathBuf::from("debug"));
        let older = (now - Duration::from_secs(60), PathBuf::from("older"));
        let future = (now + Duration::from_secs(3_600), PathBuf::from("release"));
        assert_eq!(newest_trusted([future.clone(), debug.clone()].into_iter(), now), Some(PathBuf::from("debug")));
        assert_eq!(newest_trusted([older, debug].into_iter(), now), Some(PathBuf::from("debug")));
        assert_eq!(newest_trusted([future].into_iter(), now), Some(PathBuf::from("release")));
    }

    #[test]
    fn a_dev_binary_resolves_when_one_is_built() {
        assert_eq!(resolve_server_binary(None).is_ok(), newest_dev_binary().is_some());
    }

    #[test]
    fn content_falls_back_to_the_repo_content_folder() {
        assert!(resolve_content_dir(None).ends_with("content"));
    }

    #[test]
    fn debug_builds_read_the_repo_content_over_a_staged_copy() {
        let staged = std::env::temp_dir().join(format!("gc-content-test-{}", std::process::id()));
        fs::create_dir_all(staged.join("server").join("galaxies")).unwrap();
        fs::create_dir_all(staged.join("server").join("factions")).unwrap();
        let resolved = resolve_content_dir(Some(&staged));
        let _ = fs::remove_dir_all(&staged);
        if cfg!(debug_assertions) {
            assert!(resolved.ends_with("content"), "{}", resolved.display());
        } else {
            assert_eq!(resolved, staged.join("server"));
        }
    }
}
