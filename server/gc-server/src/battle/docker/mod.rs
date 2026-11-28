//! The dedicated battle host: runs one Kyber server container per battle through the Docker engine.

mod port;

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use gc_battle::BattleSpec;
use regex::Regex;
use tokio::sync::mpsc;
use tracing::{info, warn};

pub use port::{BollardPort, ContainerSpec, DockerPort};

use super::shell::StartError;
use crate::config::{Env, KyberConfig, Secret};

/// Where the game install is mounted in the container.
const GAME_MOUNT: &str = "/mnt/battlefront";
/// Where the server mods are mounted in the container.
const MODS_MOUNT: &str = "/mnt/mods";
/// Where this match's plugin copy is mounted in the container.
const PLUGIN_MOUNT: &str = "/mnt/gc-plugin";
/// The plugin mount as the game sees it: it runs under Wine, where `Z:` is the container root.
const PLUGIN_WINE_PATH: &str = "Z:\\mnt\\gc-plugin";
/// Label that marks the containers this server made.
const LABEL: (&str, &str) = ("gc.role", "kyber");
/// Grace for stopping a container that is being replaced or cleaned up at boot.
const STALE_STOP_SECONDS: i32 = 2;

/// Everything the container host needs, checked once at startup.
#[derive(Debug, Clone)]
pub struct DockerSettings {
    image: String,
    container_name: String,
    battlefront_dir: PathBuf,
    mods_dir: Option<PathBuf>,
    pull: bool,
    ready: Regex,
    hosting_limit: String,
    ready_timeout: Duration,
    stop_seconds: i32,
    kyber_token: Secret,
    maxima_credentials: Secret,
}

impl DockerSettings {
    /// Reads the Docker settings from the `kyber` config and the secrets from the environment.
    ///
    /// # Errors
    /// Fails, with the reason, when the game folder, a secret, or the ready pattern is missing or invalid.
    pub fn from_config(kyber: &KyberConfig, env: &Env) -> Result<Self, String> {
        let battlefront_dir = kyber
            .battlefront_dir
            .clone()
            .ok_or("Dedicated battles need kyber.battlefrontDir (the Battlefront II install to mount)")?;
        if !battlefront_dir.is_dir() {
            return Err(format!("kyber.battlefrontDir {} is not a folder", battlefront_dir.display()));
        }
        if let Some(mods) = kyber.mods_dir.as_deref().filter(|mods| !mods.is_dir()) {
            return Err(format!("kyber.modsDir {} is not a folder", mods.display()));
        }
        let secret = |name: &str| env.get(name).map(Secret::new).ok_or_else(|| format!("Dedicated battles need {name} in the environment"));
        let ready = Regex::new(&kyber.ready_log_regex).map_err(|err| format!("kyber.readyLogRegex is not a valid pattern: {err}"))?;
        if ready.captures_len() < 2 {
            return Err("kyber.readyLogRegex needs one capture group for the server id".to_owned());
        }
        Ok(Self {
            image: kyber.image.clone(),
            container_name: kyber.container_name.clone(),
            battlefront_dir,
            mods_dir: kyber.mods_dir.clone(),
            pull: kyber.pull,
            ready,
            hosting_limit: kyber.hosting_limit_pattern.clone(),
            ready_timeout: Duration::from_secs(kyber.ready_timeout_seconds),
            stop_seconds: i32::try_from(kyber.stop_timeout_seconds).unwrap_or(i32::MAX),
            kyber_token: secret("KYBER_TOKEN")?,
            maxima_credentials: secret("MAXIMA_CREDENTIALS")?,
        })
    }
}

/// Runs battle containers one at a time and remembers the one that is up.
#[derive(Debug)]
pub struct DockerEngine {
    port: std::sync::Arc<dyn DockerPort>,
    settings: DockerSettings,
    running: Option<String>,
}

impl DockerEngine {
    /// An engine over `port`; nothing runs until [`DockerEngine::start`].
    #[must_use]
    pub fn new(port: std::sync::Arc<dyn DockerPort>, settings: DockerSettings) -> Self {
        Self { port, settings, running: None }
    }

    /// Removes containers an earlier process left behind.
    pub async fn clean_up_stale(&self) {
        self.port.remove_labeled(LABEL.0, LABEL.1, STALE_STOP_SECONDS).await;
    }

    /// Starts the battle container, publishes `link_port` on loopback for the plugin link, and waits
    /// for the Kyber server id the game logs once it has registered.
    ///
    /// # Errors
    /// Fails, with a message free of secrets, when Docker, the image, the container, or the server
    /// registration fails or times out.
    pub async fn start(
        &mut self,
        spec: &BattleSpec,
        password: &str,
        plugin_dir: &Path,
        link_port: u16,
    ) -> Result<String, StartError> {
        let outcome = self.start_inner(spec, password, plugin_dir, link_port).await;
        outcome.map_err(|message| StartError::Refused(self.scrub(message, password)))
    }

    /// The start without secret scrubbing.
    async fn start_inner(&mut self, spec: &BattleSpec, password: &str, plugin_dir: &Path, link_port: u16) -> Result<String, String> {
        self.stop().await;
        self.port.ping().await?;
        self.port.ensure_image(&self.settings.image, self.settings.pull).await?;
        self.port.remove_labeled(LABEL.0, LABEL.1, STALE_STOP_SECONDS).await;
        if !spec.mods.is_empty() && self.settings.mods_dir.is_none() {
            warn!(mods = spec.mods.len(), "battle.docker.mods_not_mounted");
        }
        let container = ContainerSpec {
            name: self.settings.container_name.clone(),
            image: self.settings.image.clone(),
            env: container_env(&self.settings, spec, password),
            binds: container_binds(&self.settings, plugin_dir),
            label: (LABEL.0.to_owned(), LABEL.1.to_owned()),
            publish: Some(link_port),
        };
        let id = self.port.run(container).await?;
        self.running = Some(id.clone());
        let lines = self.port.logs(&id);
        match wait_for_server_id(lines, &self.settings.ready, &self.settings.hosting_limit, self.settings.ready_timeout).await {
            Ok(server_id) => {
                info!(server_id = %server_id, "battle.docker.ready");
                Ok(server_id)
            }
            Err(message) => {
                self.stop().await;
                Err(message)
            }
        }
    }

    /// Stops and removes the running battle container, if there is one.
    pub async fn stop(&mut self) {
        if let Some(id) = self.running.take() {
            self.port.remove(&id, self.settings.stop_seconds).await;
        }
    }

    /// Hides the token, the account credentials, and the battle password in a message.
    fn scrub(&self, message: String, password: &str) -> String {
        [self.settings.kyber_token.expose(), self.settings.maxima_credentials.expose(), password]
            .into_iter()
            .filter(|secret| !secret.is_empty())
            .fold(message, |text, secret| text.replace(secret, "***"))
    }
}

/// The container environment: account, server identity, map, cap, password, plugin, and mods.
fn container_env(settings: &DockerSettings, spec: &BattleSpec, password: &str) -> Vec<String> {
    let rotation = STANDARD.encode(format!("{};{}", spec.mode, spec.map));
    let mut env = vec![
        format!("KYBER_TOKEN={}", settings.kyber_token.expose()),
        format!("MAXIMA_CREDENTIALS={}", settings.maxima_credentials.expose()),
        format!("KYBER_SERVER_NAME={}", spec.server_name),
        format!("KYBER_MAP_ROTATION={rotation}"),
        format!("KYBER_SERVER_MAX_PLAYERS={}", spec.max_players),
        format!("KYBER_SERVER_PASSWORD={password}"),
        format!("KYBER_DEV_PLUGIN_PATH={PLUGIN_WINE_PATH}"),
    ];
    if settings.mods_dir.is_some() {
        env.push(format!("KYBER_MOD_FOLDER={MODS_MOUNT}"));
    }
    env
}

/// The bind mounts: the game and mods read-only, and this match's plugin copy read-only.
fn container_binds(settings: &DockerSettings, plugin_dir: &Path) -> Vec<String> {
    let mut binds = vec![format!("{}:{GAME_MOUNT}:ro", settings.battlefront_dir.display())];
    if let Some(mods) = &settings.mods_dir {
        binds.push(format!("{}:{MODS_MOUNT}:ro", mods.display()));
    }
    binds.push(format!("{}:{PLUGIN_MOUNT}:ro", plugin_dir.display()));
    binds
}

/// Reads container output until the ready pattern names the server id, the hosting-limit text
/// appears, the output ends, or the time runs out.
async fn wait_for_server_id(
    mut lines: mpsc::Receiver<String>,
    ready: &Regex,
    hosting_limit: &str,
    timeout: Duration,
) -> Result<String, String> {
    let wait = async {
        while let Some(line) = lines.recv().await {
            if !hosting_limit.is_empty() && line.contains(hosting_limit) {
                return Err("The Kyber account hosting limit is reached (2 servers at once); wait about 40 s for stale servers to expire".to_owned());
            }
            if let Some(id) = ready.captures(&line).and_then(|found| found.get(1)).map(|id| id.as_str().trim()).filter(|id| !id.is_empty()) {
                return Ok(id.to_owned());
            }
        }
        Err("The battle container stopped before the Kyber server registered".to_owned())
    };
    tokio::time::timeout(timeout, wait)
        .await
        .unwrap_or_else(|_| Err(format!("Timed out after {} s waiting for the Kyber server to register", timeout.as_secs())))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Settings over temp-free fake paths, for the pure builders.
    fn settings(mods: bool) -> DockerSettings {
        DockerSettings {
            image: "img".to_owned(),
            container_name: "gc-kyber".to_owned(),
            battlefront_dir: PathBuf::from("/games/bf2"),
            mods_dir: mods.then(|| PathBuf::from("/srv/mods")),
            pull: false,
            ready: Regex::new("id: (.+)").unwrap(),
            hosting_limit: "hosting limit of".to_owned(),
            ready_timeout: Duration::from_millis(200),
            stop_seconds: 5,
            kyber_token: Secret::new("tok-123"),
            maxima_credentials: Secret::new("persona:pw-456"),
        }
    }

    /// A one-battle spec.
    fn spec() -> BattleSpec {
        BattleSpec { server_name: "GC".to_owned(), map: "Levels/MP/Naboo".to_owned(), mode: "Mode1".to_owned(), max_players: 40, mods: vec![] }
    }

    /// Feeds lines to the readiness wait.
    async fn wait(lines: &[&str]) -> Result<String, String> {
        let (tx, rx) = mpsc::channel(8);
        for line in lines {
            tx.send((*line).to_owned()).await.unwrap();
        }
        drop(tx);
        let settings = settings(false);
        wait_for_server_id(rx, &settings.ready, &settings.hosting_limit, settings.ready_timeout).await
    }

    #[test]
    fn the_environment_names_the_account_map_and_plugin() {
        let env = container_env(&settings(true), &spec(), "pw");
        assert!(env.contains(&"KYBER_SERVER_PASSWORD=pw".to_owned()));
        assert!(env.contains(&"KYBER_SERVER_MAX_PLAYERS=40".to_owned()));
        assert!(env.contains(&format!("KYBER_DEV_PLUGIN_PATH={PLUGIN_WINE_PATH}")));
        assert!(env.contains(&format!("KYBER_MOD_FOLDER={MODS_MOUNT}")));
        let rotation = env.iter().find_map(|entry| entry.strip_prefix("KYBER_MAP_ROTATION=")).unwrap();
        assert_eq!(STANDARD.decode(rotation).unwrap(), b"Mode1;Levels/MP/Naboo");
        assert!(!container_env(&settings(false), &spec(), "pw").iter().any(|entry| entry.starts_with("KYBER_MOD_FOLDER")));
    }

    #[test]
    fn mounts_are_read_only_and_mods_are_optional() {
        let binds = container_binds(&settings(true), Path::new("/work/plugin"));
        assert_eq!(binds, ["/games/bf2:/mnt/battlefront:ro", "/srv/mods:/mnt/mods:ro", "/work/plugin:/mnt/gc-plugin:ro"]);
        assert_eq!(container_binds(&settings(false), Path::new("/work/plugin")).len(), 2);
    }

    #[tokio::test]
    async fn the_server_id_comes_from_the_registration_line() {
        assert_eq!(wait(&["booting", "[Server] id: abc123 "]).await.unwrap(), "abc123");
    }

    #[tokio::test]
    async fn the_hosting_limit_ends_the_wait_with_a_clear_message() {
        let err = wait(&["Error: hosting limit of 2 reached"]).await.unwrap_err();
        assert!(err.contains("hosting limit"), "{err}");
    }

    #[tokio::test]
    async fn a_silent_container_times_out_and_a_dead_one_is_reported() {
        let (tx, rx) = mpsc::channel(1);
        let s = settings(false);
        let err = wait_for_server_id(rx, &s.ready, &s.hosting_limit, s.ready_timeout).await.unwrap_err();
        assert!(err.starts_with("Timed out"), "{err}");
        drop(tx);
        assert!(wait(&[]).await.unwrap_err().contains("stopped"));
    }
}
