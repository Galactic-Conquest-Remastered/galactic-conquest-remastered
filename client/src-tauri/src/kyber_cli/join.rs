// Decides how to join a Kyber match and keeps the password out of argv and logs.
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use crate::mods::{raw_mods_for, ModIdentity};

use super::grpc;
use super::module_log::JoinWait;
use super::wrapper;
use super::{KyberError, KyberErrorCode, StartGameOptions};

// Patched Kyber.dll Client.JoinServer copies joinToken and transitions the running game.
const LIVE_JOIN_APPLIES_TOKEN: bool = true;
// Times a join into the running game is sent when Kyber's server lookup fails.
const JOIN_ATTEMPTS: u32 = 3;
// Pause before a join is sent again after a failed lookup.
const JOIN_RETRY_DELAY: Duration = Duration::from_secs(2);
// How long the running game has to log its join outcome after the request.
const JOIN_START_TIMEOUT: Duration = Duration::from_secs(60);
// What the player reads when every lookup failed.
const LOOKUP_FAILED: &str = "Kyber could not find the battle's server, so Battlefront did not join it. Try joining again.";

static INTERFACE_PORT: Mutex<Option<u16>> = Mutex::new(None);
// Per-launch 256-bit bearer token passed to Kyber.dll in KYBER_INTERFACE_TOKEN.
static INTERFACE_TOKEN: Mutex<Option<String>> = Mutex::new(None);
// Random bytes in a Kyber interface token.
const INTERFACE_TOKEN_BYTES: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinRoute {
    RunningGame,
    Relaunch,
}

// Resolved public server record used to build a JoinServer request.
pub struct ResolvedServer {
    pub requires_proxy: bool,
    pub ip: Option<String>,
    pub port: Option<u32>,
}

// One proxy address from Proxy.GetList.
pub struct ProxyEndpoint {
    pub ip: String,
}

// Fields sent to the injected module. The password is not one of them.
pub struct JoinCall {
    pub server_id: String,
    pub ip: String,
    pub port: u32,
    pub proxied: bool,
    pub join_token: String,
}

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

// Picks RunningGame only when the module can accept a token-bearing JoinServer.
pub fn choose_join_path(interface_open: bool, has_token: bool, live_join_applies_token: bool) -> JoinRoute {
    if interface_open && has_token && live_join_applies_token {
        JoinRoute::RunningGame
    } else {
        JoinRoute::Relaunch
    }
}

// Builds the local JoinServer body from a lookup. Password stays out of this struct.
pub fn build_join_call(
    server_id: &str,
    server: &ResolvedServer,
    proxy: Option<&ProxyEndpoint>,
    join_token: &str,
) -> Result<JoinCall, String> {
    if server_id.is_empty() {
        return Err("Kyber server id is empty.".to_string());
    }
    if join_token.is_empty() {
        return Err("Kyber join token is empty.".to_string());
    }
    if server.requires_proxy {
        let ip = proxy
            .map(|item| item.ip.trim())
            .filter(|ip| !ip.is_empty())
            .ok_or_else(|| "Kyber proxy list was empty.".to_string())?;
        return Ok(JoinCall {
            server_id: server_id.to_string(),
            ip: ip.to_string(),
            port: 0,
            proxied: true,
            join_token: join_token.to_string(),
        });
    }
    let ip = server
        .ip
        .as_deref()
        .map(str::trim)
        .filter(|ip| !ip.is_empty())
        .ok_or_else(|| "Kyber server did not include an address.".to_string())?;
    let port = server.port.filter(|port| *port > 0).ok_or_else(|| {
        "Kyber server did not include a port.".to_string()
    })?;
    Ok(JoinCall {
        server_id: server_id.to_string(),
        ip: ip.to_string(),
        port,
        proxied: false,
        join_token: join_token.to_string(),
    })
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
    let token = super::auth::cached_token().or_else(|| {
        if open {
            super::auth::ensure_auth()
                .ok()
                .and_then(|_| super::auth::cached_token())
        } else {
            None
        }
    });
    let route = choose_join_path(open, token.is_some(), LIVE_JOIN_APPLIES_TOKEN);
    let parked = super::parked_with(mods);
    log_join(&format!(
        "server {server_id}: route {route:?} (interface open {open}, token {}, parked with these mods {parked})",
        token.is_some()
    ));
    if route == JoinRoute::RunningGame && parked {
        if let (Some(port), Some(token)) = (port, token) {
            match join_parked(port, server_id, password, &token) {
                Ok(()) => return Ok(None),
                Err(message) => {
                    let safe = redact_secrets(&message, &[password, token.as_str()]);
                    if port_open(port) {
                        log_join(&format!("server {server_id}: join into the running game failed: {safe}"));
                        return Err(join_error(&safe));
                    }
                    log_join(&format!("server {server_id}: the running game closed ({safe}); relaunching"));
                }
            }
        }
    }
    crate::game_session::retire();
    log_join(&format!("server {server_id}: relaunching Battlefront through kyber_cli"));
    let pid = relaunch(server_id, password, raw_mods).inspect_err(|error| {
        log_join(&format!("server {server_id}: relaunch failed: {}", error.message));
    })?;
    log_join(&format!("server {server_id}: relaunched Battlefront, pid {pid}"));
    super::remember_parked_mods(mods);
    on_game(pid).map_err(|message| join_error(&message))?;
    Ok(Some(pid))
}

// Joins the parked game on `port`: waits for its menu, sends the join, and waits for the module to start it. Kyber
// answers the request before it looks the server up, and that lookup can fail on a network blip, so a failed lookup
// is sent again up to JOIN_ATTEMPTS times before it becomes an error the player sees.
fn join_parked(port: u16, server_id: &str, password: &str, token: &str) -> Result<(), String> {
    let waited = Instant::now();
    super::module_log::wait_until_loaded(port, super::MENU_LOAD_TIMEOUT)?;
    log_join(&format!("server {server_id}: the running game's menu was ready after {} ms", waited.elapsed().as_millis()));
    for attempt in 1..=JOIN_ATTEMPTS {
        super::module_log::expect_join();
        grpc::join_running(port, server_id, password, token)?;
        match super::module_log::wait_for_join(server_id, port, JOIN_START_TIMEOUT)? {
            JoinWait::Started => {
                log_join(&format!("server {server_id}: the running game started joining (attempt {attempt})"));
                return Ok(());
            }
            JoinWait::Unwatched => {
                log_join(&format!("server {server_id}: join sent to a game this app did not launch; its outcome is not followed"));
                return Ok(());
            }
            JoinWait::LookupFailed => {
                log_join(&format!("server {server_id}: Kyber's server lookup failed (attempt {attempt} of {JOIN_ATTEMPTS})"));
            }
        }
        if attempt < JOIN_ATTEMPTS {
            thread::sleep(JOIN_RETRY_DELAY);
        }
    }
    Err(LOOKUP_FAILED.to_string())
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

    // Running-game join stays off while the module drops the join token.
    #[test]
    fn parked_game_relaunches_until_the_module_copies_the_token() {
        assert_eq!(
            choose_join_path(true, true, false),
            JoinRoute::Relaunch
        );
        assert_eq!(
            choose_join_path(true, true, true),
            JoinRoute::RunningGame
        );
        assert_eq!(
            choose_join_path(false, true, true),
            JoinRoute::Relaunch
        );
        assert_eq!(
            choose_join_path(true, false, true),
            JoinRoute::Relaunch
        );
        assert!(LIVE_JOIN_APPLIES_TOKEN);
    }

    // Proxied dedicated servers join through the proxy, not a public IP.
    #[test]
    fn proxied_join_call_uses_the_proxy_and_omits_the_password() {
        let call = build_join_call(
            "server-1",
            &ResolvedServer {
                requires_proxy: true,
                ip: None,
                port: None,
            },
            Some(&ProxyEndpoint {
                ip: "203.0.113.8".to_string(),
            }),
            "token-value",
        )
        .unwrap();
        assert!(call.proxied);
        assert_eq!(call.ip, "203.0.113.8");
        assert_eq!(call.port, 0);
        assert_eq!(call.server_id, "server-1");
        let rendered = format!("{} {} {}", call.server_id, call.ip, call.join_token);
        assert!(!rendered.contains("s3cret"));
    }

    // A direct server uses the address from GetServer.
    #[test]
    fn direct_join_call_uses_server_address() {
        let call = build_join_call(
            "server-2",
            &ResolvedServer {
                requires_proxy: false,
                ip: Some("10.0.0.4".to_string()),
                port: Some(25200),
            },
            None,
            "token-value",
        )
        .unwrap();
        assert!(!call.proxied);
        assert_eq!(call.port, 25200);
        assert_eq!(call.ip, "10.0.0.4");
    }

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
