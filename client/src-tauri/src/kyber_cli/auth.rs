// Runs kyber_cli get_token and checks for a Kyber auth token.
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use super::join::redact_text;
use super::bundle::cli_path;
use super::{KyberError, KyberErrorCode};

const TOKEN_MARKER: &str = "Kyber auth token:";
const PERSONA_MARKER: &str = "Logged in as ";
// Our kyber_cli's get_token prints Kyber's LoginResponse id and name: what a server sees for this player on join.
const USER_ID_MARKER: &str = "Kyber user id:";
const USER_NAME_MARKER: &str = "Kyber user name:";
// Longest the EA sign-in may stay open in the browser (a password reset included) before get_token is stopped.
const SIGN_IN_DEADLINE: Duration = Duration::from_secs(10 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(200);
// How long to wait for the CLI's output once it exited.
const PIPE_GRACE: Duration = Duration::from_secs(2);
const CLOSING: &str = "Application is closing.";
const RESTARTED: &str = "EA sign-in was restarted.";

// The running get_token. Maxima's sign-in listener holds 127.0.0.1:31033 until it gets a code, so a get_token left
// behind by a closed app steals the next sign-in's redirect and leaves that browser tab blank.
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
// Numbers each get_token run, so a cancelled run's waiter never claims the run that replaced it.
static NEXT_RUN: AtomicU64 = AtomicU64::new(0);
static TOKEN: Mutex<Option<String>> = Mutex::new(None);
static IDENTITY: Mutex<KyberIdentity> = Mutex::new(KyberIdentity {
    persona_name: None,
    kyber_user_id: None,
});

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KyberIdentity {
    pub persona_name: Option<String>,
    pub kyber_user_id: Option<String>,
}

// One get_token run and its number.
struct Running {
    run: u64,
    child: Child,
}

/// Lines of get_token output the app log keeps when sign-in fails; a Dart stack ends with an uninformative line.
const FAILURE_LINES: usize = 60;

/// The last `count` non-empty lines of `log`.
fn last_lines(log: &str, count: usize) -> String {
    let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join("
")
}

// Ensures EA and Kyber auth via get_token (browser login when needed).
pub fn ensure_auth() -> Result<KyberIdentity, KyberError> {
    let cli = cli_path()?;
    let directory = cli.parent().unwrap_or(Path::new(".")).to_path_buf();
    let mut command = Command::new(&cli);
    command
        .arg("get_token")
        .current_dir(&directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);

    crate::app_log::info("kyber", &format!("get_token: running {}", cli.display()));
    let started = Instant::now();
    let (run, stdout, stderr) = {
        let mut running = lock_running();
        if running.is_some() {
            return Err(KyberError { code: KyberErrorCode::AuthFailed, message: "EA sign-in is already running.".to_string() });
        }
        let mut child = command.spawn().map_err(|error| {
            crate::app_log::error("kyber", &format!("get_token: could not start: {error}"));
            KyberError { code: KyberErrorCode::AuthFailed, message: format!("Could not run kyber_cli get_token: {error}") }
        })?;
        let stdout = drain(child.stdout.take());
        let stderr = drain(child.stderr.take());
        let run = NEXT_RUN.fetch_add(1, Ordering::SeqCst);
        *running = Some(Running { run, child });
        (run, stdout, stderr)
    };

    let finish = wait_for_exit(run, started);
    let log = format!("{}{}", collected(&stdout), collected(&stderr));
    let status = match finish {
        Finish::Exited(status) => status,
        Finish::Stopped(reason) => {
            crate::app_log::info("kyber", &format!("get_token: stopped after {} ms: {reason}", started.elapsed().as_millis()));
            return Err(KyberError { code: KyberErrorCode::AuthFailed, message: reason.to_string() });
        }
    };
    let token = parse_kyber_token(&log).unwrap_or_default();
    let tail = if status.success() {
        String::new()
    } else {
        format!("; last lines:
{}", redact_text(&last_lines(&log, FAILURE_LINES), &token))
    };
    crate::app_log::info(
        "kyber",
        &format!("get_token: exit {:?} after {} ms{tail}", status.code(), started.elapsed().as_millis()),
    );

    if status.success() && log.contains(TOKEN_MARKER) {
        return Ok(remember_login(&log));
    }

    Err(KyberError {
        code: KyberErrorCode::AuthFailed,
        message: auth_error_message(&log, status.success()),
    })
}

// Kills a running get_token (app closing, or the player restarting sign-in) so it does not keep Maxima's sign-in port.
pub fn cancel_sign_in() {
    if let Some(running) = lock_running().take() {
        kill(running.child);
    }
}

// How a get_token run ended: the CLI exited, or we stopped it (app closing, a restart, or the sign-in deadline).
enum Finish {
    Exited(ExitStatus),
    Stopped(&'static str),
}

// Polls get_token run `run` until it exits, is cancelled, the app closes, or the sign-in deadline passes.
fn wait_for_exit(run: u64, started: Instant) -> Finish {
    loop {
        {
            let mut running = lock_running();
            let Some(current) = running.as_mut().filter(|current| current.run == run) else {
                return Finish::Stopped(if super::is_shutting_down() { CLOSING } else { RESTARTED });
            };
            if let Ok(Some(status)) = current.child.try_wait() {
                running.take();
                return Finish::Exited(status);
            }
            if let Some(reason) = stop_reason(super::is_shutting_down(), started.elapsed()) {
                if let Some(stopped) = running.take() {
                    kill(stopped.child);
                }
                return Finish::Stopped(reason);
            }
        }
        thread::sleep(POLL_INTERVAL);
    }
}

// Why a get_token that is still running should be stopped, if it should.
fn stop_reason(closing: bool, waited: Duration) -> Option<&'static str> {
    if closing {
        Some(CLOSING)
    } else if waited > SIGN_IN_DEADLINE {
        Some("EA sign-in did not finish within 10 minutes. Restart the app to try again.")
    } else {
        None
    }
}

// Kills only kyber_cli, not its process tree: the browser it opened for sign-in can be its child.
fn kill(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
}

// Reads a child pipe to the end on its own thread so the CLI never blocks on a full pipe.
fn drain(pipe: Option<impl Read + Send + 'static>) -> Receiver<String> {
    let (sender, receiver) = mpsc::channel();
    if let Some(mut pipe) = pipe {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
            let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
        });
    }
    receiver
}

// Output a drained pipe collected. Empty if a process the CLI started still holds the pipe open.
fn collected(receiver: &Receiver<String>) -> String {
    receiver.recv_timeout(PIPE_GRACE).unwrap_or_default()
}

// Locks the running get_token.
fn lock_running() -> std::sync::MutexGuard<'static, Option<Running>> {
    RUNNING.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Last identity captured from get_token.
pub fn identity() -> KyberIdentity {
    lock_identity().clone()
}

// In-memory Kyber account token for CreateJoinToken. Never written to disk or logs.
pub(super) fn cached_token() -> Option<String> {
    lock_token().clone()
}

// Stores the Kyber user id, the name servers see (else the EA persona) and the opaque token.
fn remember_login(log: &str) -> KyberIdentity {
    let identity = KyberIdentity {
        persona_name: value_after(log, USER_NAME_MARKER).or_else(|| parse_persona_name(log)),
        kyber_user_id: value_after(log, USER_ID_MARKER).filter(|id| !id.chars().any(char::is_whitespace)),
    };
    if let Some(token) = parse_kyber_token(log) {
        *lock_token() = Some(token);
    }
    *lock_identity() = identity.clone();
    identity
}

// Pulls the EA persona display name from the get_token success line.
pub(super) fn parse_persona_name(log: &str) -> Option<String> {
    let rest = value_after(log, PERSONA_MARKER)?;
    let name = rest.strip_suffix('.').unwrap_or(&rest).trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

// Pulls the opaque Kyber token. Callers must not log the return value.
pub(super) fn parse_kyber_token(log: &str) -> Option<String> {
    value_after(log, TOKEN_MARKER)
}

// The trimmed text after `marker` on the first line that has it; None when absent or empty.
fn value_after(log: &str, marker: &str) -> Option<String> {
    let line = log.lines().find(|line| line.contains(marker))?;
    let value = line.split(marker).nth(1)?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

// Locks the cached token.
fn lock_token() -> std::sync::MutexGuard<'static, Option<String>> {
    TOKEN.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Locks the cached identity.
fn lock_identity() -> std::sync::MutexGuard<'static, KyberIdentity> {
    IDENTITY.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Picks a short user-facing message from kyber_cli output.
fn auth_error_message(log: &str, exited_ok: bool) -> String {
    if let Some(line) = log.lines().find(|line| line.contains("gRPC Error")) {
        let token = parse_kyber_token(log).unwrap_or_default();
        return redact_text(line.trim(), &token);
    }
    if log.contains("An error occurred") {
        return "Kyber authentication failed. Complete EA sign-in in the browser and try again."
            .to_string();
    }
    if !exited_ok {
        return "kyber_cli get_token failed. Sign in with EA when the browser opens, then restart."
            .to_string();
    }
    "Kyber did not return an auth token.".to_string()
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

#[cfg(test)]
mod tests {
    use super::*;

    // Persona comes from the CLI line. The token is not part of the identity.
    #[test]
    fn parses_persona_and_keeps_the_token_out_of_identity() {
        let log = "Logged in as Ada Skywalker.\nKyber auth token: tok-secret\n";
        assert_eq!(parse_persona_name(log).as_deref(), Some("Ada Skywalker"));
        assert_eq!(parse_kyber_token(log).as_deref(), Some("tok-secret"));
        let identity = remember_login(log);
        assert_eq!(identity.persona_name.as_deref(), Some("Ada Skywalker"));
        assert!(identity.kyber_user_id.is_none());
        let rendered = format!("{:?}", identity.persona_name);
        assert!(!rendered.contains("tok-secret"));
    }

    // get_token stops when the app closes or the sign-in runs past the deadline, and not before.
    #[test]
    fn get_token_stops_on_close_or_deadline() {
        let soon = Duration::from_secs(1);
        assert_eq!(stop_reason(false, soon), None);
        assert!(stop_reason(true, soon).is_some(), "closing the app left get_token running");
        assert!(stop_reason(false, SIGN_IN_DEADLINE + soon).is_some(), "an abandoned sign-in waits forever");
    }
}
