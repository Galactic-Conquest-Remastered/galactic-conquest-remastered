// Kyber module log (%APPDATA%\ArmchairDevelopers\Kyber\Logs): cursors, appended lines, and the game client's state.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use super::join;

/// The line Kyber logs on every client state change, followed by the new state.
const STATE_MARKER: &str = "Client state changed to ";
/// The state a client sits in once its current level (the menu included) has loaded.
const LOADED_STATE: &str = "Ingame";
/// Kyber's `Client::JoinServer` logs this, then the server id and " at ", once its server lookup passed.
const JOIN_STARTED_MARKER: &str = "[Client] Joining server ";
/// Kyber's `Client::JoinServer` logs this, then the server id and " not found", when its server lookup failed.
const JOIN_FAILED_MARKER: &str = "[Client] Server ";
/// How often a wait reads the log and checks the game.
const POLL: Duration = Duration::from_millis(250);
/// What the player reads when Battlefront closes while a battle is starting.
pub const GAME_CRASHED: &str = "Battlefront crashed while starting the battle.";

// Where to resume reading the module log so older lines are ignored.
pub struct LogCursor {
    pub path: Option<PathBuf>,
    pub offset: u64,
}

// Byte offset of the live Kyber log, or the start of a log that does not exist yet.
pub fn log_cursor() -> LogCursor {
    match newest_log(&logs_dir()) {
        Some(path) => {
            let offset = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            LogCursor { path: Some(path), offset }
        }
        None => LogCursor { path: None, offset: 0 },
    }
}

// Points the cursor at a newer log. A new file is read from the start.
pub fn follow_log(cursor: &mut LogCursor, newest: Option<PathBuf>) -> bool {
    let Some(newest) = newest else {
        return false;
    };
    if cursor.path.as_ref() == Some(&newest) {
        return false;
    }
    cursor.path = Some(newest);
    cursor.offset = 0;
    true
}

// Appends a chunk and returns every complete line, keeping a partial tail.
pub fn take_lines(pending: &mut String, chunk: &str) -> Vec<String> {
    pending.push_str(chunk);
    let mut lines = Vec::new();
    while let Some(index) = pending.find('\n') {
        let mut line: String = pending.drain(..=index).collect();
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
        lines.push(line);
    }
    lines
}

// Reads bytes appended since offset. A shorter file is treated as a new log.
pub fn read_new(path: &Path, offset: &mut u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len < *offset {
        *offset = 0;
    }
    file.seek(SeekFrom::Start(*offset)).ok()?;
    let mut bytes = Vec::new();
    file.take(len - *offset).read_to_end(&mut bytes).ok()?;
    *offset = len;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

// The newest kyber_*.log in the module log folder.
pub fn newest_log_now() -> Option<PathBuf> {
    newest_log(&logs_dir())
}

// %APPDATA%\ArmchairDevelopers\Kyber\Logs
fn logs_dir() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    PathBuf::from(appdata).join("ArmchairDevelopers").join("Kyber").join("Logs")
}

// Newest kyber_*.log in the module log folder.
fn newest_log(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("kyber_") && name.ends_with(".log"))
        })
        .max_by_key(|path| std::fs::metadata(path).and_then(|meta| meta.modified()).ok())
}

/// What the module logged about a server join: its lookup passed and the join started, or the lookup failed.
#[derive(Debug, Clone, PartialEq, Eq)]
enum JoinOutcome {
    Started(String),
    LookupFailed(String),
}

/// How a wait for a join ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinWait {
    /// The module found the server and started joining it.
    Started,
    /// The module's server lookup failed, so the game stayed where it was.
    LookupFailed,
    /// This app did not launch the game, so its log is not followed.
    Unwatched,
}

/// Follows the current game's log from its launch and keeps the client's latest state and join outcome.
struct StateWatch {
    cursor: LogCursor,
    pending: String,
    state: Option<String>,
    join: Option<JoinOutcome>,
}

impl StateWatch {
    /// Reads the lines logged since the last look (switching to `newest` when a new log file began) and keeps the
    /// latest client state among them.
    fn catch_up(&mut self, newest: Option<PathBuf>) {
        if follow_log(&mut self.cursor, newest) {
            self.pending.clear();
        }
        let Some(path) = self.cursor.path.clone() else { return };
        let Some(chunk) = read_new(&path, &mut self.cursor.offset) else { return };
        for line in take_lines(&mut self.pending, &chunk) {
            if let Some(state) = client_state(&line) {
                self.state = Some(state.to_owned());
            }
            if let Some(outcome) = join_outcome(&line) {
                self.join = Some(outcome);
            }
        }
    }
}

/// The watch over the game this app launched; none before the first launch.
static WATCH: Mutex<Option<StateWatch>> = Mutex::new(None);

// Locks the watch, recovering from a poisoned lock.
fn watch() -> MutexGuard<'static, Option<StateWatch>> {
    WATCH.lock().unwrap_or_else(|poison| poison.into_inner())
}

// The state named by a client state line, if `line` is one.
fn client_state(line: &str) -> Option<&str> {
    let at = line.find(STATE_MARKER)?;
    Some(line[at + STATE_MARKER.len()..].trim())
}

// The join outcome named by `line`, if it is one of the module's join lines.
fn join_outcome(line: &str) -> Option<JoinOutcome> {
    if let Some(at) = line.find(JOIN_STARTED_MARKER) {
        let rest = &line[at + JOIN_STARTED_MARKER.len()..];
        let id = rest.split(' ').next()?;
        return rest[id.len()..].starts_with(" at ").then(|| JoinOutcome::Started(id.to_owned()));
    }
    let at = line.find(JOIN_FAILED_MARKER)?;
    let rest = &line[at + JOIN_FAILED_MARKER.len()..];
    let id = rest.split(' ').next()?;
    rest[id.len()..].starts_with(" not found").then(|| JoinOutcome::LookupFailed(id.to_owned()))
}

/// Starts following the log for a game about to launch; lines from before the launch are ignored.
pub fn watch_new_game() {
    *watch() = Some(StateWatch { cursor: log_cursor(), pending: String::new(), state: None, join: None });
}

/// Forgets earlier join outcomes before the game is asked to join, so a wait sees only this join's lines.
pub fn expect_join() {
    if let Some(watching) = watch().as_mut() {
        watching.catch_up(newest_log_now());
        watching.join = None;
    }
}

// This join's outcome so far for `server_id`; None when this app has not launched the game it talks to.
fn join_outcome_for(server_id: &str) -> Option<Option<JoinWait>> {
    let mut guard = watch();
    let watching = guard.as_mut()?;
    watching.catch_up(newest_log_now());
    Some(match &watching.join {
        Some(JoinOutcome::Started(id)) if id == server_id => Some(JoinWait::Started),
        Some(JoinOutcome::LookupFailed(id)) if id == server_id => Some(JoinWait::LookupFailed),
        _ => None,
    })
}

/// Waits until the running game logs how its join of `server_id` went (after `expect_join` and the request). Kyber
/// answers the join request before it looks the server up, so a failed lookup shows only in its log. Fails when the
/// game closes or `timeout` passes; a game this app did not launch is not watched and returns `Unwatched` at once.
pub fn wait_for_join(server_id: &str, port: u16, timeout: Duration) -> Result<JoinWait, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match join_outcome_for(server_id) {
            None => return Ok(JoinWait::Unwatched),
            Some(Some(outcome)) => return Ok(outcome),
            Some(None) => {}
        }
        if !join::port_open(port) {
            return Err(GAME_CRASHED.to_string());
        }
        if Instant::now() >= deadline {
            return Err("Battlefront did not start joining the battle in time.".to_string());
        }
        thread::sleep(POLL);
    }
}

/// Forgets the loaded state after the game was told to load another level (leaving a battle reloads the menu).
pub fn expect_level_change() {
    if let Some(watching) = watch().as_mut() {
        watching.catch_up(newest_log_now());
        watching.state = None;
    }
}

/// True once the client has loaded its current level; None when this app has not launched the game it talks to.
fn level_loaded() -> Option<bool> {
    let mut guard = watch();
    let watching = guard.as_mut()?;
    watching.catch_up(newest_log_now());
    Some(watching.state.as_deref() == Some(LOADED_STATE))
}

/// True when the game this app launched has finished loading its current level; false while it loads or when this
/// app is not watching it.
pub fn is_level_loaded() -> bool {
    level_loaded() == Some(true)
}

/// Waits until the running game has finished loading its current level (the menu) before it is asked to host or
/// join: a request that lands mid-load can crash Battlefront. Fails when the game closes or `timeout` passes; a game
/// this app did not launch is not watched and passes at once.
pub fn wait_until_loaded(port: u16, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if level_loaded() != Some(false) {
            return Ok(());
        }
        if !join::port_open(port) {
            return Err(GAME_CRASHED.to_string());
        }
        if Instant::now() >= deadline {
            return Err("Battlefront did not finish loading its menu in time.".to_string());
        }
        thread::sleep(POLL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A log created after the cursor was taken replaces the old file.
    #[test]
    fn follows_a_log_opened_after_the_cursor() {
        let mut cursor = LogCursor { path: Some(PathBuf::from("kyber_2026-10-17.log")), offset: 80 };
        assert!(follow_log(&mut cursor, Some(PathBuf::from("kyber_2026-10-18.log"))));
        assert_eq!(cursor.offset, 0);
        assert!(!follow_log(&mut cursor, Some(PathBuf::from("kyber_2026-10-18.log"))));
        assert_eq!(cursor.offset, 0);
    }

    // A chunk can end in the middle of a line.
    #[test]
    fn splits_chunks_on_newlines_and_keeps_the_tail() {
        let mut pending = String::new();
        let first = take_lines(&mut pending, "alpha\r\nbe");
        assert_eq!(first, vec!["alpha".to_string()]);
        let second = take_lines(&mut pending, "ta\n");
        assert_eq!(second, vec!["beta".to_string()]);
        assert!(pending.is_empty());
    }

    // Client state lines name the state; other lines name none.
    #[test]
    fn reads_the_client_state_from_a_log_line() {
        let line = "[2026-11-27 18:18:57.374] [KYBER] [info] [Client] Client state changed to Ingame";
        assert_eq!(client_state(line), Some("Ingame"));
        assert_eq!(client_state("[Client] Client state changed to StartLoadingLevel"), Some("StartLoadingLevel"));
        assert_eq!(client_state("[ModLoader] Loading bundle Levels/Frontend/Frontend"), None);
    }

    // Join lines name their server; the authenticated-as line and other lines are not join outcomes.
    #[test]
    fn reads_join_outcomes_from_log_lines() {
        let started = "[2026-12-06 20:15:35.245] [KYBER] [info] [Client] Joining server 1771944e at ash.kyberprx.live:0 [Proxied: 1]";
        assert_eq!(join_outcome(started), Some(JoinOutcome::Started("1771944e".into())));
        let failed = "[2026-12-06 19:10:45.100] [KYBER] [error] [Client] Server 4f91e308 not found, connection failed!";
        assert_eq!(join_outcome(failed), Some(JoinOutcome::LookupFailed("4f91e308".into())));
        assert_eq!(join_outcome("[Client] Joining server authenticated as 421207819 player 0"), None);
        assert_eq!(join_outcome("[Client] Joining game with authentication"), None);
        assert_eq!(join_outcome("[Client] Server started"), None);
    }

    // The watch keeps the latest state across reads, including a line split between them.
    #[test]
    fn the_watch_keeps_the_latest_state() {
        let dir = std::env::temp_dir().join(format!("gc-module-log-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let log = dir.join("kyber_test.log");
        let loading = "[Client] Client state changed to StartLoadingLevel\n";
        std::fs::write(&log, format!("{loading}[Client] Client state changed to Ing")).unwrap();
        let mut watching = StateWatch { cursor: LogCursor { path: None, offset: 0 }, pending: String::new(), state: None, join: None };
        watching.catch_up(Some(log.clone()));
        assert_eq!(watching.state.as_deref(), Some("StartLoadingLevel"));
        std::fs::write(&log, format!("{loading}[Client] Client state changed to Ingame\n")).unwrap();
        watching.catch_up(Some(log.clone()));
        assert_eq!(watching.state.as_deref(), Some(LOADED_STATE));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
