// Decides how to join a Kyber match and keeps the password out of argv and logs.
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use crate::mods::{raw_mods_for, ModIdentity};

use super::grpc;
use super::wrapper;
use super::{KyberError, KyberErrorCode, StartGameOptions};

static INTERFACE_PORT: Mutex<Option<u16>> = Mutex::new(None);
// Per-launch 256-bit bearer token passed to Kyber.dll in KYBER_INTERFACE_TOKEN.
static INTERFACE_TOKEN: Mutex<Option<String>> = Mutex::new(None);
// Random bytes in a Kyber interface token.
const INTERFACE_TOKEN_BYTES: usize = 32;

// Remembers the interface port passed to the parked game.
pub fn remember_interface_port(port: u16) {
    *lock_port() = Some(port);
}

// Port the running module should be listening on, if we launched it.
pub fn interface_port() -> Option<u16> {
    *lock_port()
}

// Generates a fresh 256-bit hex token for the module's local gRPC interface.
pub fn new_interface_token() -> Result<String, String> {
    let mut bytes = [0u8; INTERFACE_TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("Could not generate a Kyber interface token: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

// Remembers the bearer token passed to the running module.
pub fn remember_interface_token(token: String) {
    *lock_interface_token() = Some(token);
}

// Bearer token for the running module's gRPC interface, if this app launched it.
pub fn interface_token() -> Option<String> {
    lock_interface_token().clone()
}

// Sets KYBER_INTERFACE_TOKEN on the child process when present.
pub fn apply_interface_token_env(command: &mut Command, token: &str) {
    if !token.is_empty() {
        command.env("KYBER_INTERFACE_TOKEN", token);
    }
}

// The only env pair that carries the match password.
pub fn password_env(password: &str) -> (&'static str, &str) {
    ("KYBER_SERVER_PASSWORD", password)
}

// Sets KYBER_SERVER_PASSWORD on the child. Does not add argv.
pub fn apply_password_env(command: &mut Command, password: Option<&str>) {
    if let Some(password) = password {
        if !password.is_empty() {
            let (key, value) = password_env(password);
            command.env(key, value);
        }
    }
}

// Replaces a secret with a fixed marker. Empty secrets are left alone.
pub fn redact_text(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    text.replace(secret, "[redacted]")
}

// Redacts every non-empty secret, longest first so a short piece cannot unblock a longer one.
pub fn redact_secrets(text: &str, secrets: &[&str]) -> String {
    let mut ordered: Vec<&str> = secrets.iter().copied().filter(|secret| !secret.is_empty()).collect();
    ordered.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    let mut out = text.to_string();
    for secret in ordered {
        out = out.replace(secret, "[redacted]");
    }
    out
}

// Fills --interface-port when the caller did not, and remembers it for a later join.
pub fn prepare_launch(options: &StartGameOptions) -> StartGameOptions {
    let mut owned = options.clone();
    let missing = owned
        .interface_port
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_none();
    if missing {
        if let Ok(port) = reserve_port() {
            owned.interface_port = Some(port.to_string());
        }
    }
    if let Some(port) = owned.interface_port.as_deref().and_then(|value| value.parse::<u16>().ok()) {
        remember_interface_port(port);
    }
    owned
}

// Joins server_id. None means the parked game was signaled; Some(pid) means a new process, which `on_game` records
// while the boot lock is still held, so a pre-warm can never start a second game over it.
pub fn join_match(
    server_id: &str,
    password: &str,
    mods: &[ModIdentity],
    on_game: impl FnOnce(u32) -> Result<(), String>,
) -> Result<Option<u32>, KyberError> {
    if server_id.trim().is_empty() {
        return Err(join_error("Kyber server id is empty."));
    }
    if password.is_empty() {
        return Err(join_error("Kyber join password is empty."));
    }
    let _boot_guard = super::lock_boot();
    super::set_parked_idle(false);
    super::set_parked_throttle(false);
    let raw_mods = raw_mods_for(mods).map_err(|message| join_error(&message))?;
    let port = interface_port();
    let open = port.map(port_open).unwrap_or(false);
    // A game still in this server from the last battle was carried to the new map by the host's level change.
    if open && super::parked_with(mods) && port.and_then(grpc::joined_server_id).as_deref() == Some(server_id.trim()) {
        log_join(&format!("server {server_id}: the running game is already in it, nothing to join"));
        return Ok(None);
    }
    crate::game_session::retire();
    log_join(&format!(
        "server {server_id}: launching Battlefront through kyber_cli (interface open {open}, parked with these mods {})",
        super::parked_with(mods)
    ));
    let pid = relaunch(server_id, password, raw_mods).inspect_err(|error| {
        log_join(&format!("server {server_id}: relaunch failed: {}", error.message));
    })?;
    log_join(&format!("server {server_id}: relaunched Battlefront, pid {pid}"));
    super::remember_parked_mods(mods);
    on_game(pid).map_err(|message| join_error(&message))?;
    Ok(Some(pid))
}

// Writes one join step to app.log. Callers pass no password or token.
fn log_join(message: &str) {
    crate::app_log::info("join", message);
}

// Starts Battlefront again with --server-id. Password goes out through the child env only.
fn relaunch(server_id: &str, password: &str, raw_mods: Option<String>) -> Result<u32, KyberError> {
    let options = StartGameOptions {
        server_id: Some(server_id.to_string()),
        raw_mods,
        password: Some(password.to_string()),
        skip_updates: true,
        ..StartGameOptions::default()
    };
    wrapper::start(&options).map_err(|error| KyberError {
        code: error.code,
        message: redact_text(&error.message, password),
    })
}

// True when something accepts TCP on the module's interface port.
pub fn port_open(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&address, Duration::from_millis(400)).is_ok()
}

// Binds port 0 and returns the kernel-assigned port.
pub fn reserve_port() -> std::io::Result<u16> {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

// Join failure that is safe to show. Callers must already have redacted secrets.
fn join_error(message: &str) -> KyberError {
    KyberError {
        code: KyberErrorCode::StartFailed,
        message: message.to_string(),
    }
}

// Locks the remembered interface port.
fn lock_port() -> std::sync::MutexGuard<'static, Option<u16>> {
    INTERFACE_PORT.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Locks the remembered interface bearer token.
fn lock_interface_token() -> std::sync::MutexGuard<'static, Option<String>> {
    INTERFACE_TOKEN.lock().unwrap_or_else(|poison| poison.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Password env is one variable, never an argument name.
    #[test]
    fn password_env_is_only_the_kyber_variable() {
        let (key, value) = password_env("hunter2-secret");
        assert_eq!(key, "KYBER_SERVER_PASSWORD");
        assert_eq!(value, "hunter2-secret");
        assert!(!key.contains("hunter2-secret"));
    }

    // Log text and error strings lose the password.
    #[test]
    fn redact_text_strips_the_password() {
        let secret = "pw-never-log";
        let raw = format!("join failed ({secret}) env KYBER_SERVER_PASSWORD={secret}");
        let cleaned = redact_text(&raw, secret);
        assert!(!cleaned.contains(secret));
        assert!(cleaned.contains("[redacted]"));
        assert_eq!(redact_text("plain", ""), "plain");
    }

    // Interface tokens are 64 lowercase hex characters and differ on every launch.
    #[test]
    fn interface_tokens_are_random_256_bit_hex() {
        let first = new_interface_token().unwrap();
        let second = new_interface_token().unwrap();
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }
}
