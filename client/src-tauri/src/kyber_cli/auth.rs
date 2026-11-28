// Runs kyber_cli get_token and checks for a Kyber auth token.
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Mutex;

use super::join::redact_text;
use super::bundle::cli_path;
use super::{KyberError, KyberErrorCode};

const TOKEN_MARKER: &str = "Kyber auth token:";
const PERSONA_MARKER: &str = "Logged in as ";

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
    let started = std::time::Instant::now();
    let output = command.output().map_err(|error| {
        crate::app_log::error("kyber", &format!("get_token: could not start: {error}"));
        KyberError { code: KyberErrorCode::AuthFailed, message: format!("Could not run kyber_cli get_token: {error}") }
    })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let log = format!("{stdout}{stderr}");
    let token = parse_kyber_token(&log).unwrap_or_default();
    let tail = if output.status.success() {
        String::new()
    } else {
        format!("; last line: {}", redact_text(log.trim().lines().last().unwrap_or_default(), &token))
    };
    crate::app_log::info(
        "kyber",
        &format!("get_token: exit {:?} after {} ms{tail}", output.status.code(), started.elapsed().as_millis()),
    );

    if output.status.success() && log.contains(TOKEN_MARKER) {
        return Ok(remember_login(&log));
    }

    Err(KyberError {
        code: KyberErrorCode::AuthFailed,
        message: auth_error_message(&log, output.status.success()),
    })
}

// Last identity captured from get_token. The Kyber user id is not in that output.
pub fn identity() -> KyberIdentity {
    lock_identity().clone()
}

// In-memory Kyber account token for CreateJoinToken. Never written to disk or logs.
pub(super) fn cached_token() -> Option<String> {
    lock_token().clone()
}

// Stores the persona line and the opaque token. get_token does not print LoginResponse.id.
fn remember_login(log: &str) -> KyberIdentity {
    let identity = KyberIdentity {
        persona_name: parse_persona_name(log),
        // Gap: CLI prints the persona display name and an opaque token, not LoginResponse.id.
        kyber_user_id: None,
    };
    if let Some(token) = parse_kyber_token(log) {
        *lock_token() = Some(token);
    }
    *lock_identity() = identity.clone();
    identity
}

// Pulls the EA persona display name from the get_token success line.
pub(super) fn parse_persona_name(log: &str) -> Option<String> {
    let line = log.lines().find(|line| line.contains(PERSONA_MARKER))?;
    let rest = line.split(PERSONA_MARKER).nth(1)?.trim();
    let name = rest.strip_suffix('.').unwrap_or(rest).trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

// Pulls the opaque Kyber token. Callers must not log the return value.
pub(super) fn parse_kyber_token(log: &str) -> Option<String> {
    let line = log.lines().find(|line| line.contains(TOKEN_MARKER))?;
    let token = line.split(TOKEN_MARKER).nth(1)?.trim();
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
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
}
