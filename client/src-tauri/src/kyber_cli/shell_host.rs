//! Loopback HTTP the master calls to start a listen server in this desktop session.
//!
//! Requests are served one at a time, and `POST /battle/stop` leaves whatever battle runs. Only the
//! gc-master this app spawned may call: a request needs the per-session bearer token, the exact
//! loopback `Host` (no DNS rebinding), no `Origin` (no web page), and a JSON body, and a start may
//! only name the plugin folder this app staged.
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use subtle::ConstantTimeEq;

use super::listen::{self, ListenOutcome, ListenStart};
use crate::instance::Profile;

/// Random bytes in the session token; 256 bits, so another local process cannot guess it.
const TOKEN_BYTES: usize = 32;
/// Largest request head or body the shell reads.
const MAX_REQUEST_BYTES: usize = 65_536;

/// Starts one battle and returns the Kyber server id. Implementations must not log the password.
pub trait BattleShell: Send + Sync {
    /// Hosts the battle in the host's game: its server id, and the password of a reused server.
    fn start(&self, request: ListenStart) -> Result<ListenOutcome, String>;
    /// Ends the battle in the host's game: back to the menu, or kept on its server when its mods cannot load the menu.
    fn stop(&self) -> Result<(), String>;
}

/// The real shell. Launches Battlefront when the battle starts and no game is running.
struct LiveShell {
    profile: Profile,
    on_game: Arc<dyn Fn(u32) -> Result<(), String> + Send + Sync>,
}

impl BattleShell for LiveShell {
    /// Starts the server, then tracks a game this call launched.
    fn start(&self, request: ListenStart) -> Result<ListenOutcome, String> {
        self.profile.ensure_game_allowed()?;
        listen::start_listen(request, |pid| (self.on_game)(pid))
    }

    /// Leaves the battle, or keeps the game on its server when its mods cannot load the menu.
    fn stop(&self) -> Result<(), String> {
        super::leave_battle()
    }
}

/// Bound listener. Drop or shutdown unblocks accept.
pub struct ShellHost {
    port: u16,
    token: String,
    shutdown: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl ShellHost {
    /// Listens on 127.0.0.1 for starts that use `plugin_dir`. on_game runs with the pid when this
    /// battle had to launch Battlefront.
    pub fn spawn(
        plugin_dir: &Path,
        profile: Profile,
        on_game: impl Fn(u32) -> Result<(), String> + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let shell = Arc::new(LiveShell {
            profile,
            on_game: Arc::new(on_game),
        });
        Self::spawn_with(shell, plugin_dir)
    }

    /// Same listener with a test double for StartServer.
    pub fn spawn_with(shell: Arc<dyn BattleShell>, plugin_dir: &Path) -> Result<Self, String> {
        let plugin_dir = fs::canonicalize(plugin_dir)
            .map_err(|error| format!("Could not resolve the plugin folder: {error}"))?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| format!("Could not bind the battle shell: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("Could not read the battle shell port: {error}"))?
            .port();
        let token = new_token()?;
        let server = Server {
            guard: Guard::new(port, &token, plugin_dir),
            shell,
        };
        let shutdown = Arc::new(AtomicBool::new(false));
        let flag = shutdown.clone();
        let thread = thread::Builder::new()
            .name("gc-battle-shell".to_string())
            .spawn(move || accept_loop(listener, flag, server))
            .map_err(|error| format!("Could not start the battle shell: {error}"))?;
        Ok(Self {
            port,
            token,
            shutdown,
            thread: Some(thread),
        })
    }

    /// Port the master should call.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Bearer token the master must send; new for every listener.
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Stops accept. Safe to call once.
    pub fn shutdown(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for ShellHost {
    /// Closes the listener when the session ends.
    fn drop(&mut self) {
        if self.thread.is_some() {
            self.shutdown();
        }
    }
}

/// A fresh random token as hex.
fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("Could not make the battle shell token: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Connections served at once; more are closed at once, so a local program cannot pile up threads.
const MAX_OPEN_CONNECTIONS: usize = 8;

/// Accepts connections until shutdown connects to itself, serving each on its own thread, so a slow or idle
/// caller never holds up gc-master's start and stop calls.
fn accept_loop(listener: TcpListener, shutdown: Arc<AtomicBool>, server: Server) {
    let server = Arc::new(server);
    let open = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    loop {
        let (stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(_) => break,
        };
        if shutdown.load(Ordering::SeqCst) {
            break;
        }
        if open.fetch_add(1, Ordering::SeqCst) >= MAX_OPEN_CONNECTIONS {
            open.fetch_sub(1, Ordering::SeqCst);
            continue;
        }
        let (server, open) = (Arc::clone(&server), Arc::clone(&open));
        let spawned = thread::Builder::new().name("gc-battle-shell-conn".to_string()).spawn(move || {
            server.handle(stream);
            open.fetch_sub(1, Ordering::SeqCst);
        });
        if spawned.is_err() {
            warn_spawn_failed();
        }
    }
}

/// Logs that a connection thread could not start; the caller's connection was dropped.
fn warn_spawn_failed() {
    crate::app_log::error("battle-shell", "Could not start a connection thread");
}

/// Why a request was refused: its status and error text.
struct Refusal {
    status: u16,
    message: &'static str,
}

/// What every request must carry, fixed when the listener starts.
struct Guard {
    host: String,
    authorization: String,
    plugin_dir: PathBuf,
}

impl Guard {
    /// Requires the loopback `Host` with `port`, `token`, and starts that use `plugin_dir` (canonical).
    fn new(port: u16, token: &str, plugin_dir: PathBuf) -> Self {
        Self {
            host: format!("127.0.0.1:{port}"),
            authorization: format!("Bearer {token}"),
            plugin_dir,
        }
    }

    /// Refuses a request from a web page, through another host name, without the token, or not JSON.
    fn admit(&self, head: &Head) -> Result<(), Refusal> {
        if head.has("origin") || head.header("host") != Some(self.host.as_str()) {
            return Err(Refusal { status: 403, message: "Forbidden" });
        }
        let given = head.header("authorization").unwrap_or_default().as_bytes();
        if !bool::from(given.ct_eq(self.authorization.as_bytes())) {
            return Err(Refusal { status: 401, message: "Unauthorized" });
        }
        let media = head.header("content-type").unwrap_or_default();
        let essence = media.split(';').next().unwrap_or_default().trim();
        if !essence.eq_ignore_ascii_case("application/json") {
            return Err(Refusal { status: 415, message: "The body must be application/json" });
        }
        Ok(())
    }

    /// Accepts `dir` only when it is the plugin folder this app staged. A network path is refused
    /// before any disk access, so the check cannot make Windows contact another machine.
    fn check_plugin_dir(&self, dir: &str) -> Result<(), &'static str> {
        let path = Path::new(dir);
        if is_network_path(path) {
            return Err("pluginDir must be a folder on this computer.");
        }
        match fs::canonicalize(path) {
            Ok(canonical) if canonical == self.plugin_dir => Ok(()),
            _ => Err("pluginDir is not the plugin folder this app staged."),
        }
    }
}

/// True for UNC and device paths: anything with a Windows prefix other than a drive letter.
fn is_network_path(path: &Path) -> bool {
    match path.components().next() {
        Some(Component::Prefix(prefix)) => !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
        _ => false,
    }
}

/// The guard and the shell it lets requests through to.
struct Server {
    guard: Guard,
    shell: Arc<dyn BattleShell>,
}

impl Server {
    /// Reads one HTTP/1.1 request and writes a JSON response. The body is not logged.
    fn handle(&self, mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let Ok((head, early)) = read_head(&mut stream) else {
            write_json(&mut stream, 400, r#"{"error":"Bad request"}"#);
            return;
        };
        if let Err(refusal) = self.guard.admit(&head) {
            write_json(&mut stream, refusal.status, &json_error(refusal.message));
            return;
        }
        let Ok(body) = read_body(&mut stream, head.content_length, early) else {
            write_json(&mut stream, 400, r#"{"error":"Bad request"}"#);
            return;
        };
        match head.route.as_str() {
            "POST /battle/stop" => match self.shell.stop() {
                Ok(()) => write_json(&mut stream, 200, r#"{"ok":true}"#),
                Err(error) => write_json(&mut stream, 502, &json_error(&error)),
            },
            "POST /battle/start" => self.start(&mut stream, &body),
            _ => write_json(&mut stream, 404, r#"{"error":"Not found"}"#),
        }
    }

    /// Starts a battle from a start body and answers with its server id or a redacted error.
    fn start(&self, stream: &mut TcpStream, body: &str) {
        let request = match listen::parse_start(body) {
            Ok(request) => request,
            Err(error) => return write_json(stream, 400, &json_error(&error)),
        };
        if let Some(Err(error)) = request.plugin_dir.as_deref().map(|dir| self.guard.check_plugin_dir(dir)) {
            return write_json(stream, 400, &json_error(error));
        }
        let password = request.password.clone();
        match self.shell.start(request) {
            Ok(outcome) if outcome.server_id.trim().is_empty() || outcome.server_id.contains(&password) => {
                write_json(stream, 500, r#"{"error":"Kyber did not return a server id."}"#);
            }
            Ok(outcome) => {
                let mut reply = serde_json::json!({ "serverId": outcome.server_id });
                // A reused server keeps the password it started with; the campaign must hand joiners that one.
                if let Some(kept) = outcome.password {
                    reply["password"] = serde_json::Value::String(kept);
                }
                write_json(stream, 200, &reply.to_string());
            }
            Err(error) => {
                let safe = listen::redact_start_error(&error, &password);
                write_json(stream, 500, &json_error(&safe));
            }
        }
    }
}

/// The request line and headers of one request.
struct Head {
    route: String,
    headers: Vec<(String, String)>,
    content_length: usize,
}

impl Head {
    /// Parses the text before the blank line; Content-Length is required and bounded.
    fn parse(text: &str) -> Result<Self, ()> {
        let mut lines = text.lines();
        let request_line = lines.next().unwrap_or("").trim();
        let route = request_line.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
        let headers: Vec<(String, String)> = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()))
            .collect();
        let mut head = Self { route, headers, content_length: 0 };
        head.content_length = head.header("content-length").and_then(|value| value.parse().ok()).ok_or(())?;
        if head.content_length > MAX_REQUEST_BYTES {
            return Err(());
        }
        Ok(head)
    }

    /// The first value of a header, by lowercase name.
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    /// True when the header is present at all.
    fn has(&self, name: &str) -> bool {
        self.headers.iter().any(|(key, _)| key == name)
    }
}

/// Reads up to the blank line; returns the head and any body bytes read with it.
fn read_head(stream: &mut TcpStream) -> Result<(Head, Vec<u8>), ()> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        let read = stream.read(&mut tmp).map_err(|_| ())?;
        if read == 0 {
            return Err(());
        }
        buf.extend_from_slice(&tmp[..read]);
        if buf.len() > MAX_REQUEST_BYTES {
            return Err(());
        }
        if let Some(index) = find_header_end(&buf) {
            break index;
        }
    };
    let head = Head::parse(&String::from_utf8_lossy(&buf[..header_end]))?;
    Ok((head, buf[header_end + 4..].to_vec()))
}

/// Reads the rest of a `length`-byte body that began with `early`.
fn read_body(stream: &mut TcpStream, length: usize, early: Vec<u8>) -> Result<String, ()> {
    let mut body = early;
    let mut tmp = [0u8; 2048];
    while body.len() < length {
        let read = stream.read(&mut tmp).map_err(|_| ())?;
        if read == 0 {
            return Err(());
        }
        body.extend_from_slice(&tmp[..read]);
    }
    body.truncate(length);
    Ok(String::from_utf8_lossy(&body).into_owned())
}

/// Index of the blank line between headers and body.
fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|window| window == b"\r\n\r\n")
}

/// One JSON error object. The message is already redacted.
fn json_error(message: &str) -> String {
    serde_json::json!({ "error": message }).to_string()
}

/// Writes a small JSON response and closes.
fn write_json(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = if status == 200 { "OK" } else { "Error" };
    let bytes = body.as_bytes();
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeShell;

    impl BattleShell for FakeShell {
        /// Echoes a fixed id, or fails with the password still in the text.
        fn start(&self, request: ListenStart) -> Result<ListenOutcome, String> {
            if request.map == "FAIL" {
                return Err(format!("module rejected {}", request.password));
            }
            Ok(ListenOutcome { server_id: "kyber-shell-id".to_string(), password: None })
        }

        /// Nothing to leave in a test.
        fn stop(&self) -> Result<(), String> {
            Ok(())
        }
    }

    /// A fresh folder standing in for the staged plugin.
    fn staged(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gc-shell-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("staging dir");
        dir
    }

    /// A shell host over a fresh staged folder.
    fn host(tag: &str) -> (ShellHost, PathBuf) {
        let dir = staged(tag);
        (ShellHost::spawn_with(Arc::new(FakeShell), &dir).expect("bind"), dir)
    }

    /// The headers gc-master sends.
    fn trusted(host: &ShellHost) -> Vec<(&'static str, String)> {
        vec![
            ("Host", format!("127.0.0.1:{}", host.port())),
            ("Authorization", format!("Bearer {}", host.token())),
            ("Content-Type", "application/json".to_string()),
        ]
    }

    /// Sends one request with `headers` and returns the whole response.
    fn send(port: u16, path: &str, headers: &[(&str, String)], body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let lines: String = headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
        let payload = format!(
            "POST {path} HTTP/1.1\r\n{lines}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(payload.as_bytes()).expect("write");
        let mut response = String::new();
        stream.read_to_string(&mut response).expect("read");
        response
    }

    /// Sends one request the way gc-master does.
    fn post(host: &ShellHost, path: &str, body: &str) -> String {
        send(host.port(), path, &trusted(host), body)
    }

    /// A start body naming `plugin_dir`.
    fn start_body(plugin_dir: &str) -> String {
        serde_json::json!({
            "name": "GC", "map": "Levels/MP/Hoth_01/Hoth_01", "mode": "PlanetaryBattles",
            "password": "pw", "maxPlayers": 8, "pluginDir": plugin_dir,
        })
        .to_string()
    }

    /// A local program that opens a connection and dribbles bytes cannot hold up gc-master's real request.
    #[test]
    fn a_trickling_connection_does_not_stall_an_authorized_request() {
        let (host, _dir) = host("trickle");
        let mut slow = TcpStream::connect(("127.0.0.1", host.port())).expect("connect");
        slow.write_all(b"P").expect("write");
        let started = std::time::Instant::now();
        let reply = post(&host, "/battle/stop", "{}");
        let waited = started.elapsed();
        drop(slow);
        assert!(reply.contains("\"ok\":true"), "{reply}");
        assert!(waited < Duration::from_secs(2), "the real request waited {waited:?} behind a slow connection");
    }

    /// Start returns the id. A leaked password in an error is stripped.
    #[test]
    fn start_returns_id_and_redacts_errors() {
        let (host, _dir) = host("start");
        let ok = post(
            &host,
            "/battle/start",
            r#"{"name":"GC","map":"Levels/MP/Hoth_01/Hoth_01","mode":"PlanetaryBattles","password":"pw-secret","maxPlayers":20}"#,
        );
        assert!(ok.contains("\"serverId\":\"kyber-shell-id\""));
        assert!(!ok.contains("pw-secret"));
        let stopped = post(&host, "/battle/stop", "{}");
        assert!(stopped.contains("\"ok\":true"));
        let leaked = post(
            &host,
            "/battle/start",
            r#"{"name":"GC","map":"FAIL","mode":"PlanetaryBattles","password":"pw-secret","maxPlayers":20}"#,
        );
        assert!(leaked.contains("400") || leaked.contains("error"));
        assert!(!leaked.contains("pw-secret"));
    }

    /// A missing or wrong token is refused before the body is used.
    #[test]
    fn requests_without_the_session_token_are_refused() {
        let (host, _dir) = host("token");
        let mut missing = trusted(&host);
        missing.retain(|(name, _)| *name != "Authorization");
        assert!(send(host.port(), "/battle/stop", &missing, "{}").starts_with("HTTP/1.1 401"));
        let mut wrong = trusted(&host);
        wrong[1].1 = "Bearer not-the-token".to_string();
        assert!(send(host.port(), "/battle/stop", &wrong, "{}").starts_with("HTTP/1.1 401"));
    }

    /// A rebound host name or any browser origin is refused, even with the token.
    #[test]
    fn requests_from_another_host_name_or_a_web_page_are_refused() {
        let (host, _dir) = host("origin");
        let mut rebound = trusted(&host);
        rebound[0].1 = format!("attacker.example:{}", host.port());
        assert!(send(host.port(), "/battle/stop", &rebound, "{}").starts_with("HTTP/1.1 403"));
        let mut page = trusted(&host);
        page.push(("Origin", "https://attacker.example".to_string()));
        assert!(send(host.port(), "/battle/stop", &page, "{}").starts_with("HTTP/1.1 403"));
    }

    /// A body that is not declared JSON is refused, so a plain HTML form cannot post one.
    #[test]
    fn bodies_that_are_not_json_are_refused() {
        let (host, _dir) = host("media");
        let mut form = trusted(&host);
        form[2].1 = "text/plain".to_string();
        assert!(send(host.port(), "/battle/stop", &form, "{}").starts_with("HTTP/1.1 415"));
    }

    /// Only the staged plugin folder may be named; other folders and network paths are refused.
    #[test]
    fn start_accepts_only_the_staged_plugin_folder() {
        let (host, dir) = host("plugin");
        let ok = post(&host, "/battle/start", &start_body(&dir.display().to_string()));
        assert!(ok.contains("kyber-shell-id"), "{ok}");
        let other = staged("plugin-other");
        let refused = post(&host, "/battle/start", &start_body(&other.display().to_string()));
        assert!(refused.starts_with("HTTP/1.1 400") && refused.contains("pluginDir"), "{refused}");
        let unc = post(&host, "/battle/start", &start_body(r"\\attacker.example\share\gc-conquest"));
        assert!(unc.starts_with("HTTP/1.1 400"), "{unc}");
    }

    /// Network and device paths are told apart from drive paths without touching the disk.
    #[cfg(windows)]
    #[test]
    fn network_paths_are_recognised() {
        assert!(is_network_path(Path::new(r"\\server\share\gc")));
        assert!(is_network_path(Path::new("//server/share/gc")));
        assert!(is_network_path(Path::new(r"\\?\UNC\server\share")));
        assert!(!is_network_path(Path::new(r"C:\Users\gc")));
        assert!(!is_network_path(Path::new(r"\\?\C:\Users\gc")));
    }
}
