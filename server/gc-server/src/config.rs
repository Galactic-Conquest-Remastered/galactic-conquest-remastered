//! Server configuration: the same JSON shape, CLI flags, and `GC_*` overrides the Node server took.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, bail};
use gc_domain::Play;
use serde::Deserialize;
use serde_json::Value;

pub use gc_protocol::HostingMode;

use crate::clock::Clock;

/// The listening socket and public identity.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Network {
    /// Bind address.
    #[serde(default = "default_host")]
    pub host: String,
    /// Bind port; 0 picks a free one.
    #[serde(default = "default_port")]
    pub port: u16,
    /// `host:port` players reach.
    pub public_address: String,
    /// TLS on or off; omitted means on unless bound to loopback.
    #[serde(default)]
    pub tls: Option<bool>,
    /// Optional password every join must give.
    #[serde(default)]
    pub join_password: Option<Secret>,
}

/// Host login settings.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuthConfig {
    /// One-time token that allows registering the host; registration is off without it.
    #[serde(default)]
    pub bootstrap_token: Option<Secret>,
    /// First lockout after a failed login.
    #[serde(default = "default_lockout_base")]
    pub login_lockout_base_ms: u64,
    /// Longest lockout.
    #[serde(default = "default_lockout_max")]
    pub login_lockout_max_ms: u64,
}

impl Default for AuthConfig {
    /// Registration off, 1 s to 60 s lockouts.
    fn default() -> Self {
        Self { bootstrap_token: None, login_lockout_base_ms: default_lockout_base(), login_lockout_max_ms: default_lockout_max() }
    }
}

/// How the campaign is hosted.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostingConfig {
    /// Local or dedicated.
    #[serde(default)]
    pub mode: HostingMode,
    /// Loopback URL of the desktop shell (local hosting).
    #[serde(default)]
    pub shell_url: Option<String>,
    /// Bearer token the desktop shell requires on every call; it makes a new one per session.
    #[serde(default)]
    pub shell_token: Option<Secret>,
    /// Singleplayer, co-op or PvP.
    #[serde(default)]
    pub play: Option<Play>,
    /// The older way to say singleplayer; `play` wins over it.
    #[serde(default)]
    pub singleplayer: bool,
}

impl HostingConfig {
    /// The campaign's mode: `play`, else what the older `singleplayer` flag says.
    #[must_use]
    pub fn play(&self) -> Play {
        self.play.unwrap_or(if self.singleplayer { Play::Singleplayer } else { Play::Pvp })
    }
}

/// Kyber battle server settings.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KyberConfig {
    /// Battles launch Kyber at all.
    #[serde(default)]
    pub enabled: bool,
    /// Docker image (dedicated).
    #[serde(default = "default_image")]
    pub image: String,
    /// Docker container name (dedicated).
    #[serde(default = "default_container")]
    pub container_name: String,
    /// Battlefront II install mounted read-only (dedicated).
    #[serde(default)]
    pub battlefront_dir: Option<PathBuf>,
    /// Folder of server mods (dedicated).
    #[serde(default)]
    pub mods_dir: Option<PathBuf>,
    /// Unpacked gc-conquest plugin to copy per match.
    #[serde(default)]
    pub plugins_path: Option<PathBuf>,
    /// Parent folder for per-match plugin copies.
    #[serde(default)]
    pub plugins_data_path: Option<PathBuf>,
    /// Server player cap.
    #[serde(default = "default_kyber_players")]
    pub max_players: u32,
    /// Seconds to wait for a battle server.
    #[serde(default = "default_ready_timeout")]
    pub ready_timeout_seconds: u64,
    /// Seconds to wait for a stop.
    #[serde(default = "default_stop_timeout")]
    pub stop_timeout_seconds: u64,
    /// Pull the image before starting.
    #[serde(default = "default_true")]
    pub pull: bool,
    /// Log pattern announcing the server id.
    #[serde(default = "default_ready_regex")]
    pub ready_log_regex: String,
    /// Log text marking a hosting-limit failure.
    #[serde(default = "default_hosting_limit")]
    pub hosting_limit_pattern: String,
}

impl Default for KyberConfig {
    /// Disabled with the Node defaults.
    fn default() -> Self {
        serde_json::from_value(serde_json::json!({})).expect("empty kyber config uses defaults")
    }
}

/// A user content folder override.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserDir {
    /// The folder.
    #[serde(default)]
    pub user_dir: Option<PathBuf>,
}

/// The whole server configuration.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerConfig {
    /// Socket and identity.
    pub server: Network,
    /// Campaign data folder.
    #[serde(default = "default_data_dir")]
    pub data_dir: PathBuf,
    /// A save of the campaign in `data_dir` to go back to before serving it.
    #[serde(default)]
    pub load_save: Option<String>,
    /// Host login.
    #[serde(default)]
    pub auth: AuthConfig,
    /// Initial campaign settings (partial; validated against content at startup).
    #[serde(default)]
    pub campaign: Value,
    /// Hosting.
    #[serde(default)]
    pub hosting: HostingConfig,
    /// Kyber.
    #[serde(default)]
    pub kyber: KyberConfig,
    /// User galaxies folder.
    #[serde(default)]
    pub galaxies: Option<UserDir>,
    /// User factions folder.
    #[serde(default)]
    pub factions: Option<UserDir>,
    /// Campaign timing and queue sizes; never read from the document, so only code (tests) can change them.
    #[serde(skip)]
    pub tuning: Tuning,
}

/// How long a new seat may go without its first socket before it is withdrawn. A client opens its socket
/// right after the join answer, so a minute covers a slow link; shorter could withdraw a seat still connecting.
pub const CLAIM_WINDOW: Duration = Duration::from_secs(60);
/// How often link health is re-classified while anyone has a link. Faster costs a commit per changed seat
/// per sweep; slower delays losing and disconnected notices.
pub const HEALTH_EVERY: Duration = Duration::from_secs(1);
/// Frames queued for one socket before it counts as stuck and is dropped. Several snapshots plus their
/// events fit; more lets a dead socket hold more memory.
pub const OUTBOX_FRAMES: usize = 64;

/// The clock, intervals, and queue sizes every campaign actor runs with.
#[derive(Debug, Clone, Copy)]
pub struct Tuning {
    /// Where campaigns read the time.
    pub clock: Clock,
    /// How long a new seat may go without its first socket before it is withdrawn.
    pub claim_window: Duration,
    /// How often link health is re-classified while anyone has a link.
    pub health_every: Duration,
    /// Frames queued for one socket before it counts as stuck and is dropped.
    pub outbox_frames: usize,
}

impl Default for Tuning {
    /// The system clock and the shipped intervals and queue size.
    fn default() -> Self {
        Self { clock: Clock::System, claim_window: CLAIM_WINDOW, health_every: HEALTH_EVERY, outbox_frames: OUTBOX_FRAMES }
    }
}

impl ServerConfig {
    /// True when TLS is on: the explicit flag, else on for every non-loopback bind.
    #[must_use]
    pub fn tls_enabled(&self) -> bool {
        self.server.tls.unwrap_or_else(|| !is_loopback(&self.server.host))
    }

    /// The user galaxy folder (default `<dataDir>/galaxies`).
    #[must_use]
    pub fn user_galaxies(&self) -> PathBuf {
        self.galaxies.as_ref().and_then(|dir| dir.user_dir.clone()).unwrap_or_else(|| self.data_dir.join("galaxies"))
    }

    /// The user faction folder (default `<dataDir>/factions`).
    #[must_use]
    pub fn user_factions(&self) -> PathBuf {
        self.factions.as_ref().and_then(|dir| dir.user_dir.clone()).unwrap_or_else(|| self.data_dir.join("factions"))
    }
}

/// A configured secret; `Debug` never prints it.
#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    /// Wraps a secret.
    #[must_use]
    pub fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }

    /// The secret text.
    #[must_use]
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    /// Prints a placeholder.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// True for `127.0.0.1`, `localhost`, and `::1` (brackets allowed).
#[must_use]
pub fn is_loopback(host: &str) -> bool {
    let host = host.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    host == "127.0.0.1" || host == "localhost" || host == "::1"
}

/// Where `--config` reads the document from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// A file path.
    File(PathBuf),
    /// Standard input (`--config -`).
    Stdin,
}

/// Parsed command line.
#[derive(Debug, Clone, Default)]
pub struct Cli {
    /// `--config` source; without one the document comes from `GC_CONFIG_JSON`.
    pub source: Option<Source>,
    /// `--check-config`: validate and exit.
    pub check_only: bool,
    /// Flag overrides as JSON pointer and value.
    overrides: Vec<(&'static str, Value)>,
    /// `--bootstrap-token-file`.
    bootstrap_file: Option<PathBuf>,
}

/// Parses the command line (`args` excludes the program name).
///
/// # Errors
/// Fails on unknown flags or missing values.
pub fn parse_cli(args: &[String]) -> anyhow::Result<Cli> {
    let mut cli = Cli::default();
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        if flag == "--check-config" {
            cli.check_only = true;
            continue;
        }
        let value = rest.next().with_context(|| format!("Missing value for {flag}"))?;
        let text = || Value::String(value.clone());
        match flag.as_str() {
            "--config" => cli.source = Some(if value == "-" { Source::Stdin } else { Source::File(value.into()) }),
            "--mode" => {
                if value != "local" && value != "dedicated" {
                    bail!("--mode must be local or dedicated");
                }
                cli.overrides.push(("/hosting/mode", text()));
            }
            "--port" => cli.overrides.push(("/server/port", Value::from(value.parse::<u16>().context("--port must be a port")?))),
            "--public-address" => cli.overrides.push(("/server/publicAddress", text())),
            "--bootstrap-token-file" => cli.bootstrap_file = Some(value.into()),
            "--kyber-image" => cli.overrides.push(("/kyber/image", text())),
            "--battlefront-dir" => {
                cli.overrides.push(("/kyber/battlefrontDir", text()));
                cli.overrides.push(("/kyber/enabled", Value::Bool(true)));
            }
            "--mods-dir" => cli.overrides.push(("/kyber/modsDir", text())),
            "--plugins-path" => cli.overrides.push(("/kyber/pluginsPath", text())),
            "--plugins-data-path" => cli.overrides.push(("/kyber/pluginsDataPath", text())),
            "--container-name" => cli.overrides.push(("/kyber/containerName", text())),
            other => bail!("Unknown argument {other}"),
        }
    }
    Ok(cli)
}

/// Builds the config from its document, `GC_*` variables, and flags, in that order of precedence.
///
/// # Errors
/// Fails when no document is given, it is not valid JSON, or the result does not validate.
pub fn load(cli: &Cli, document: &str, env: &Env) -> anyhow::Result<ServerConfig> {
    let mut raw: Value = serde_json::from_str(document).context("Config is not valid JSON")?;
    let env_overrides = [
        ("GC_PORT", "/server/port"),
        ("GC_PUBLIC_ADDRESS", "/server/publicAddress"),
        ("GC_JOIN_PASSWORD", "/server/joinPassword"),
        ("GC_DATA_DIR", "/dataDir"),
        ("GC_GALAXIES_DIR", "/galaxies/userDir"),
        ("GC_FACTIONS_DIR", "/factions/userDir"),
        ("GC_BOOTSTRAP_TOKEN", "/auth/bootstrapToken"),
        ("GC_SHELL_BATTLE_URL", "/hosting/shellUrl"),
        ("GC_SHELL_TOKEN", "/hosting/shellToken"),
    ];
    for (name, pointer) in env_overrides {
        if let Some(value) = env.get(name) {
            let value = if name == "GC_PORT" { Value::from(value.parse::<u16>().context("GC_PORT must be a port")?) } else { Value::from(value) };
            set(&mut raw, pointer, value);
        }
    }
    for (pointer, value) in &cli.overrides {
        set(&mut raw, pointer, value.clone());
    }
    if let Some(file) = &cli.bootstrap_file {
        let token = std::fs::read_to_string(file).context("Could not read --bootstrap-token-file")?;
        let token = token.trim();
        if token.is_empty() {
            bail!("--bootstrap-token-file was empty");
        }
        set(&mut raw, "/auth/bootstrapToken", Value::from(token));
    }
    let config: ServerConfig = serde_json::from_value(raw).context("Invalid server config")?;
    if config.auth.bootstrap_token.as_ref().is_some_and(|token| token.expose().len() < 16) {
        bail!("auth.bootstrapToken must be at least 16 characters");
    }
    if config.server.public_address.trim().is_empty() {
        bail!("server.publicAddress must not be empty");
    }
    Ok(config)
}

/// Sets a value at a JSON pointer, creating objects along the way.
fn set(root: &mut Value, pointer: &str, value: Value) {
    let mut node = root;
    let parts: Vec<&str> = pointer.trim_start_matches('/').split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        if !node.is_object() {
            *node = Value::Object(serde_json::Map::new());
        }
        let object = node.as_object_mut().expect("node was just made an object");
        if index + 1 == parts.len() {
            object.insert((*part).to_owned(), value);
            return;
        }
        node = object.entry((*part).to_owned()).or_insert(Value::Null);
    }
}

/// Reads the config document from its source.
///
/// # Errors
/// Fails when the source cannot be read or none is given.
pub fn read_document(source: Option<&Source>, env: &Env) -> anyhow::Result<String> {
    match source {
        Some(Source::File(path)) => std::fs::read_to_string(path).with_context(|| format!("Could not read {}", path.display())),
        Some(Source::Stdin) => first_json_value(std::io::stdin().lock()).context("Could not read config from stdin"),
        None => env.get("GC_CONFIG_JSON").map(str::to_owned).context("No config: pass --config <file|-> or set GC_CONFIG_JSON"),
    }
}

/// Reads one JSON value from `reader` and leaves the rest unread, so stdin can stay open after the
/// config: the desktop shell closes it to ask for a graceful shutdown.
///
/// # Errors
/// Fails when the stream ends before a value or the value is not JSON.
pub fn first_json_value(reader: impl std::io::Read) -> anyhow::Result<String> {
    let mut values = serde_json::Deserializer::from_reader(reader).into_iter::<Value>();
    let value = values.next().context("the stream ended before a JSON value")??;
    Ok(value.to_string())
}

/// The environment variables the server reads, captured once.
#[derive(Debug, Clone, Default)]
pub struct Env(HashMap<String, String>);

impl Env {
    /// The process environment.
    #[must_use]
    pub fn from_process() -> Self {
        Self(std::env::vars().collect())
    }

    /// A variable's value, when set and not empty.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(String::as_str).filter(|value| !value.is_empty())
    }
}

impl<const N: usize> From<[(&str, &str); N]> for Env {
    /// Builds an environment from name and value pairs.
    fn from(pairs: [(&str, &str); N]) -> Self {
        Self(pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect())
    }
}

/// The repository's `content/` folder, in debug builds only, so a shipped server holds no build-machine path.
#[cfg(debug_assertions)]
fn repo_content() -> Option<PathBuf> {
    Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content"))
}

/// A release build has no source repository.
#[cfg(not(debug_assertions))]
fn repo_content() -> Option<PathBuf> {
    None
}

/// The folder holding built-in `galaxies/` and `factions/`: `GC_CONTENT_DIR`, else next to the binary,
/// else (debug builds) the repository's `content/` folder, else `content` in the working directory.
#[must_use]
pub fn content_dir(env: &Env) -> PathBuf {
    if let Some(dir) = env.get("GC_CONTENT_DIR") {
        return PathBuf::from(dir);
    }
    let exe_dir = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf));
    let candidates = exe_dir
        .iter()
        .flat_map(|dir| [dir.join("content"), dir.join("../content")])
        .chain(repo_content());
    for candidate in candidates {
        if candidate.join("galaxies").is_dir() && candidate.join("factions").is_dir() {
            return candidate;
        }
    }
    PathBuf::from("content")
}

/// Default bind address.
fn default_host() -> String {
    "0.0.0.0".to_owned()
}
/// Default port.
fn default_port() -> u16 {
    8000
}
/// Default data folder.
fn default_data_dir() -> PathBuf {
    PathBuf::from("./data")
}
/// Default first lockout.
fn default_lockout_base() -> u64 {
    1_000
}
/// Default longest lockout.
fn default_lockout_max() -> u64 {
    60_000
}
/// Default Kyber image.
fn default_image() -> String {
    "ghcr.io/armchairdevelopers/kyber-server:latest".to_owned()
}
/// Default container name.
fn default_container() -> String {
    "gc-kyber".to_owned()
}
/// Default Kyber player cap.
fn default_kyber_players() -> u32 {
    40
}
/// Default ready timeout.
fn default_ready_timeout() -> u64 {
    300
}
/// Default stop timeout.
fn default_stop_timeout() -> u64 {
    30
}
/// `true`.
fn default_true() -> bool {
    true
}
/// Default ready log pattern.
fn default_ready_regex() -> String {
    "\\[Server\\] Registered server successfully, id: (.+)".to_owned()
}
/// Default hosting-limit text.
fn default_hosting_limit() -> String {
    "hosting limit of".to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stdin_config_is_the_first_json_value_and_the_rest_stays_unread() {
        let mut input: &[u8] = b"{\"dataDir\":\"x\"}\nleft for the watcher";
        assert_eq!(first_json_value(&mut input).unwrap(), "{\"dataDir\":\"x\"}");
        assert!(input.ends_with(b"left for the watcher"), "the config reader consumed what follows the value");
        assert!(first_json_value(&b""[..]).is_err());
    }

    #[test]
    fn env_overrides_the_document_and_flags_override_env() {
        let cli = parse_cli(&["--port".into(), "9100".into()]).unwrap();
        let config = load(&cli, r#"{"server":{"publicAddress":"x:1"}}"#, &Env::from([("GC_PORT", "9000"), ("GC_DATA_DIR", "/d")])).unwrap();
        assert_eq!(config.server.port, 9100);
        assert_eq!(config.data_dir, PathBuf::from("/d"));
    }

    #[test]
    fn the_shell_token_comes_from_env() {
        let env = Env::from([("GC_SHELL_TOKEN", "from-env")]);
        let config = load(&Cli::default(), r#"{"server":{"publicAddress":"x:1"},"hosting":{"shellToken":"doc"}}"#, &env).unwrap();
        assert_eq!(config.hosting.shell_token, Some(Secret::new("from-env")));
    }

    #[test]
    fn tls_defaults_on_unless_loopback() {
        let config = load(&Cli::default(), r#"{"server":{"publicAddress":"x:1","host":"127.0.0.1"}}"#, &Env::default()).unwrap();
        assert!(!config.tls_enabled());
        let config = load(&Cli::default(), r#"{"server":{"publicAddress":"x:1"}}"#, &Env::default()).unwrap();
        assert!(config.tls_enabled());
    }

    #[test]
    fn short_bootstrap_tokens_and_unknown_keys_are_rejected() {
        assert!(load(&Cli::default(), r#"{"server":{"publicAddress":"x:1"},"auth":{"bootstrapToken":"short"}}"#, &Env::default()).is_err());
        assert!(load(&Cli::default(), r#"{"server":{"publicAddress":"x:1"},"nope":1}"#, &Env::default()).is_err());
    }

    #[test]
    fn secrets_never_print() {
        assert_eq!(format!("{:?}", Secret("hunter2".into())), "Secret(..)");
    }
}
