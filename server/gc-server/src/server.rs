//! Startup: load content and campaigns, open auth and TLS, bind, print the ready line, and serve.

use std::collections::BTreeMap;
use std::net::{Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use gc_content::Content;
use gc_domain::{Campaign, Cx, Hosting, Settings};
use rand::SeedableRng as _;
use rand_chacha::ChaCha20Rng;
use serde::Serialize;
use socket2::{Domain, Protocol, Socket, Type};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tracing::{info, warn};

use crate::actor::{self, BattleSetup, Handle, Process, Shared, Stored};
use crate::chat::Chat;
use crate::auth::HostAuth;
use crate::battle::{BattleHost, BollardPort, DockerEngine, DockerSettings, PluginPorts, Shell, ShellQueue, Staging, local_staging};
use crate::config::{Env, HostingMode, ServerConfig, is_loopback};
use crate::http::{App, router};
use crate::ids::new_campaign_id;
use crate::ingest::{self, Ingest};
use crate::saves::{self, SaveSlots};
use crate::seats::Seats;
use crate::store::{self, CampaignDir, SCHEMA_VERSION, Save, Saver, latest_saved, saved_campaigns, write_json};
use crate::{content, link, listen, tls};

/// A started server.
#[derive(Debug)]
pub struct Running {
    /// The bound port.
    pub port: u16,
    /// What gets printed for supervisors.
    pub ready: Ready,
    /// Set to true to stop.
    pub shutdown: watch::Sender<bool>,
    /// Resolves when the listener and every campaign have stopped.
    pub done: JoinHandle<()>,
}

/// The one JSON line on stdout that tells the desktop shell the server is up.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ready {
    /// Always `ready`.
    pub event: &'static str,
    /// The bound port.
    pub port: u16,
    /// `host:port` players reach.
    pub public_address: String,
    /// What players paste to join.
    pub join_code: String,
    /// The most recently saved campaign's id.
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// The bind address.
    pub bind_host: String,
    /// The certificate pin, when TLS is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cert_fingerprint: Option<String>,
    /// True once a host has registered; until then the operator's bootstrap token opens registration.
    /// The token itself is never printed, because stdout ends up in log files.
    pub host_registered: bool,
}

/// Validates the config against the content without starting anything.
///
/// # Errors
/// Fails when the content does not load, the campaign settings are invalid, or dedicated battles lack their settings.
pub fn check(config: &ServerConfig, content_dir: &Path, env: &Env) -> anyhow::Result<()> {
    if config.kyber.enabled && config.hosting.mode == HostingMode::Dedicated {
        DockerSettings::from_config(&config.kyber, env).map_err(|reason| anyhow::anyhow!("Invalid server config: kyber — {reason}"))?;
    }
    let content = content::load(content_dir, &config.user_galaxies(), &config.user_factions())?;
    let settings = Settings::from_json(&config.campaign, &content).map_err(|err| anyhow::anyhow!("Invalid server config: campaign — {err}"))?;
    if config.hosting.mode == HostingMode::Dedicated {
        settings.check_expanded_maps().map_err(|err| anyhow::anyhow!("Invalid server config: campaign — {err}"))?;
    }
    Ok(())
}

/// Loads everything, binds the listener, and starts serving.
///
/// # Errors
/// Fails when content, saves, auth files, the certificate, or the bind fail.
pub async fn start(config: ServerConfig, content_dir: &Path, env: &Env) -> anyhow::Result<Running> {
    let content = Arc::new(content::load(content_dir, &config.user_galaxies(), &config.user_factions())?);
    std::fs::create_dir_all(&config.data_dir).with_context(|| format!("Could not create {}", config.data_dir.display()))?;
    store::restrict_dir(&config.data_dir);
    let data_lock = lock_data_dir(&config.data_dir)?;
    let auth = HostAuth::open(&config.data_dir, &config.auth)?;
    let (shutdown, shutdown_rx) = watch::channel(false);
    let (host, queue) = battle_host(&config, env, content_dir).await;
    let shared =
        Arc::new(Shared::new(Arc::clone(&content), battle_setup(&config, host).await?, process(&config, shutdown.clone())));
    if let Some(save) = &config.load_save {
        // A dedicated server keeps its config, and would go back to the save on every restart.
        anyhow::ensure!(config.hosting.mode == HostingMode::Local, "Invalid server config: loadSave is only for local hosting");
        saves::load_before_serving(&config.data_dir, save, config.tuning.clock.now())?;
    }
    let campaigns = open_campaigns(&config, &content, &shared)?;
    drop(shared);
    let certificate = certificate(&config)?;
    let listener = bind(&config).await?;
    let fingerprint = certificate.as_ref().map(|cert| cert.fingerprint.clone());
    let bound = Bound {
        port: listen::bound_port(&listener),
        match_id: campaigns.latest.clone(),
        fingerprint,
        registered: auth.registered(),
    };
    let ready = ready_line(&config, bound);
    info!(port = ready.port, join_code = %ready.join_code, host_registered = ready.host_registered, "server.ready");
    let app = App::new(campaigns.handles.clone(), auth, content)
        .with_join_password(config.server.join_password.clone())
        .with_built_at(binary_built_at());
    let acceptor = certificate.map(|cert| TlsAcceptor::from(cert.server_config));
    let stopping = Stopping { campaigns, queue };
    let done = tokio::spawn(async move {
        listen::serve(listener, acceptor, router(Arc::new(app)), shutdown_rx).await;
        stopping.finish().await;
        drop(data_lock);
    });
    Ok(Running { port: ready.port, ready, shutdown, done })
}

/// Takes an exclusive lock on the data folder for as long as the returned file lives, so a second server on the same
/// folder refuses to start instead of overwriting the live one's saves.
fn lock_data_dir(data_dir: &Path) -> anyhow::Result<std::fs::File> {
    let path = data_dir.join(".lock");
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).with_context(|| format!("Could not open {}", path.display()))?;
    file.try_lock().map_err(|_err| anyhow::anyhow!("Another server is already using {}", data_dir.display()))?;
    Ok(file)
}

/// What shutdown waits for: every campaign to save, then every queued battle cleanup.
struct Stopping {
    campaigns: Campaigns,
    queue: Option<JoinHandle<()>>,
}

impl Stopping {
    /// Stops every campaign, waits for their last saves, then for the shell queue to drain.
    async fn finish(self) {
        let Campaigns { handles, tasks, .. } = self.campaigns;
        for handle in handles.values() {
            handle.stop().await;
        }
        drop(handles);
        for task in tasks {
            let _ = task.await;
        }
        if let Some(queue) = self.queue {
            let _ = queue.await;
        }
    }
}

/// Starts the plugin event and chat link listeners and bundles them with the battle host.
async fn battle_setup(config: &ServerConfig, host: BattleHost) -> anyhow::Result<BattleSetup> {
    let ingest = Arc::new(Ingest::default());
    let ports = PluginPorts { ingest: ingest::serve(Arc::clone(&ingest)).await?, link: link::serve(Arc::clone(&ingest)).await? };
    Ok(BattleSetup { host, ingest, ports, kyber_max_players: config.kyber.max_players })
}

/// The process facts campaigns report, and the shutdown switch a local host's leave flips.
fn process(config: &ServerConfig, shutdown: watch::Sender<bool>) -> Process {
    Process {
        hosting_mode: config.hosting.mode,
        join_password_required: config.server.join_password.is_some(),
        shutdown,
        tuning: config.tuning,
    }
}
/// The TLS certificate when TLS is on; warns when credentials would travel in cleartext off loopback.
fn certificate(config: &ServerConfig) -> anyhow::Result<Option<tls::Certificate>> {
    if config.tls_enabled() {
        return tls::open(&config.data_dir, &config.server.host, &config.server.public_address).map(Some);
    }
    if !is_loopback(&config.server.host) {
        warn!(host = %config.server.host, "server.tls.off_public");
    }
    Ok(None)
}

/// Pending connections the dual-stack listener queues; the same backlog tokio's own `bind` uses.
const LISTEN_BACKLOG: i32 = 1024;

/// Binds the public listener; `::` takes IPv6 and IPv4 players on one socket.
async fn bind(config: &ServerConfig) -> anyhow::Result<TcpListener> {
    let bind_host = config.server.host.trim().trim_start_matches('[').trim_end_matches(']').to_owned();
    let listener = if bind_host.parse::<Ipv6Addr>() == Ok(Ipv6Addr::UNSPECIFIED) {
        dual_stack(config.server.port)
    } else {
        TcpListener::bind((bind_host.as_str(), config.server.port)).await
    };
    listener.with_context(|| format!("Could not listen on {}:{}", config.server.host, config.server.port))
}

/// A listener on every IPv6 and IPv4 address. Windows makes IPv6 sockets IPv6-only unless told otherwise.
fn dual_stack(port: u16) -> std::io::Result<TcpListener> {
    let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_only_v6(false)?;
    socket.set_nonblocking(true)?;
    socket.bind(&SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)).into())?;
    socket.listen(LISTEN_BACKLOG)?;
    TcpListener::from_std(socket.into())
}

/// Facts about the bound server that the ready line reports.
struct Bound {
    port: u16,
    match_id: String,
    fingerprint: Option<String>,
    registered: bool,
}

/// The ready line: where players connect, the join code, and whether a host has registered.
fn ready_line(config: &ServerConfig, bound: Bound) -> Ready {
    let public_address = public_address(&config.server.public_address, bound.port, config.server.port);
    let join_code = match &bound.fingerprint {
        Some(pin) => format!("{public_address}/{}#{pin}", bound.match_id),
        None => format!("{public_address}/{}", bound.match_id),
    };
    Ready {
        event: "ready",
        port: bound.port,
        public_address,
        join_code,
        match_id: bound.match_id,
        bind_host: config.server.host.clone(),
        cert_fingerprint: bound.fingerprint,
        host_registered: bound.registered,
    }
}

/// The running campaign actors: their handles by id, their tasks, and the most recently saved id.
struct Campaigns {
    handles: BTreeMap<String, Handle>,
    tasks: Vec<JoinHandle<()>>,
    latest: String,
}

/// Loads every saved campaign, or creates the first one from the configured settings.
fn open_campaigns(config: &ServerConfig, content: &Content, shared: &Arc<Shared>) -> anyhow::Result<Campaigns> {
    let mut ids = saved_campaigns(&config.data_dir)?;
    if ids.is_empty() {
        ids.push(create_campaign(config, content)?);
    }
    let latest = latest_saved(&config.data_dir, &ids).context("No campaign to serve")?;
    let mut handles = BTreeMap::new();
    let mut tasks = Vec::new();
    for id in ids {
        let stored = match open_campaign(config, &id) {
            Ok(stored) => stored,
            Err(err) => {
                warn!(campaign = %id, error = %format_args!("{err:#}"), "server.campaign.skipped");
                continue;
            }
        };
        let (handle, task) = actor::spawn(id.clone(), stored, Arc::clone(shared));
        handles.insert(id, handle);
        tasks.push(task);
    }
    let served: Vec<String> = handles.keys().cloned().collect();
    let latest = if served.contains(&latest) { latest } else { latest_saved(&config.data_dir, &served).context("No campaign could be loaded")? };
    Ok(Campaigns { handles, tasks, latest })
}

/// Loads one saved campaign's state and chat.
fn open_campaign(config: &ServerConfig, id: &str) -> anyhow::Result<Stored> {
    let dir = CampaignDir::new(&config.data_dir, id);
    let save = dir.load()?.with_context(|| format!("Campaign {id} vanished while loading"))?;
    let chat = Chat::open(dir.chat()).with_context(|| format!("Could not open the chat of campaign {id}"))?;
    Ok(Stored { save, saver: Saver::start(dir.state()), chat, slots: SaveSlots::new(&dir) })
}

/// Creates and saves a new campaign from the configured settings; returns its id.
fn create_campaign(config: &ServerConfig, content: &Content) -> anyhow::Result<String> {
    let id = new_campaign_id();
    let settings = Settings::from_json(&config.campaign, content)
        .map_err(|err| anyhow::anyhow!("Invalid server config: campaign — {err}"))?;
    let hosting = Hosting { mods_editable: config.hosting.mode == HostingMode::Local, play: config.hosting.play() };
    let mut rng = ChaCha20Rng::from_os_rng();
    let cx = Cx { now: config.tuning.clock.now(), rng: &mut rng, content };
    let campaign =
        Campaign::new(settings, hosting, &cx).map_err(|err| anyhow::anyhow!("Could not create the campaign: {err}"))?;
    let save = Save { schema_version: SCHEMA_VERSION, version: 0, campaign, seats: Seats::default() };
    write_json(&CampaignDir::new(&config.data_dir, &id).state(), &save)?;
    info!(campaign = %id, "server.campaign.created");
    Ok(id)
}

/// Picks the battle host from the hosting mode and Kyber settings; a shell host also returns its queue task.
async fn battle_host(config: &ServerConfig, env: &Env, content_dir: &Path) -> (BattleHost, Option<JoinHandle<()>>) {
    if !config.kyber.enabled {
        return (BattleHost::Manual, None);
    }
    match config.hosting.mode {
        HostingMode::Local => match Shell::new(
            config.hosting.shell_url.as_deref(),
            config.hosting.shell_token.clone(),
            config.kyber.ready_timeout_seconds,
        ) {
            Ok(shell) => {
                let work_root =
                    config.kyber.plugins_data_path.clone().unwrap_or_else(|| config.data_dir.join("kyber-plugin-staging"));
                let source = config.kyber.plugins_path.clone().or_else(|| plugin_source(content_dir));
                let (queue, task) = ShellQueue::spawn(shell, local_staging(env.get("GC_LOCAL_PLUGIN_DIR"), &work_root, source));
                (BattleHost::Shell(queue), Some(task))
            }
            Err(reason) => (BattleHost::Unavailable(reason.to_string()), None),
        },
        HostingMode::Dedicated => dedicated_host(config, env, content_dir).await,
    }
}

/// The Docker battle host, or `Unavailable` with the reason when the settings are not usable.
async fn dedicated_host(config: &ServerConfig, env: &Env, content_dir: &Path) -> (BattleHost, Option<JoinHandle<()>>) {
    let unavailable = |reason: String| (BattleHost::Unavailable(reason), None);
    let settings = match DockerSettings::from_config(&config.kyber, env) {
        Ok(settings) => settings,
        Err(reason) => return unavailable(reason),
    };
    let port = match BollardPort::connect() {
        Ok(port) => port,
        Err(reason) => return unavailable(format!("Docker connection settings are invalid: {reason}")),
    };
    let work_root = config.kyber.plugins_data_path.clone().unwrap_or_else(|| config.data_dir.join("kyber-plugin-staging"));
    // Docker bind-mounts need an absolute host path.
    let target = std::path::absolute(work_root.join("docker")).unwrap_or_else(|_| work_root.join("docker"));
    let source = config.kyber.plugins_path.clone().or_else(|| plugin_source(content_dir));
    let engine = DockerEngine::new(Arc::new(port), settings);
    engine.clean_up_stale().await;
    let (queue, task) = ShellQueue::spawn_docker(engine, Staging::new(source, target));
    (BattleHost::Docker(queue), Some(task))
}

/// The running binary's file time in ms since the epoch.
fn binary_built_at() -> Option<i64> {
    let modified = std::fs::metadata(std::env::current_exe().ok()?).ok()?.modified().ok()?;
    i64::try_from(modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis()).ok()
}

/// The repository's `kyber-plugin/gc-conquest`, next to the content folder.
fn plugin_source(content_dir: &Path) -> Option<PathBuf> {
    let candidate = content_dir.join("..").join("kyber-plugin").join("gc-conquest");
    candidate.is_dir().then_some(candidate)
}

/// The configured public address, with the bound port when it names none, port 0, or the bind was ephemeral.
fn public_address(configured: &str, bound: u16, configured_port: u16) -> String {
    let trimmed = configured.trim();
    let (scheme, rest) = trimmed.split_once("://").map_or(("", trimmed), |(scheme, rest)| (scheme, rest));
    let (host, port) = match rest.strip_prefix('[') {
        Some(v6) => {
            let (host, after) = v6.split_once(']').unwrap_or((v6, ""));
            (format!("[{host}]"), after.strip_prefix(':').and_then(|port| port.parse::<u16>().ok()))
        }
        None => match rest.split_once(':') {
            Some((host, port)) if !port.contains(':') => (host.to_owned(), port.parse::<u16>().ok()),
            _ => (rest.to_owned(), None),
        },
    };
    let scheme = if scheme.is_empty() { String::new() } else { format!("{scheme}://") };
    match port {
        Some(port) if port != 0 && configured_port != 0 => trimmed.to_owned(),
        _ => format!("{scheme}{host}:{bound}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_public_address_takes_the_bound_port_only_when_it_has_none() {
        assert_eq!(public_address("127.0.0.1:0", 5000, 0), "127.0.0.1:5000");
        assert_eq!(public_address("example.org", 5000, 8000), "example.org:5000");
        assert_eq!(public_address("example.org:443", 5000, 8000), "example.org:443");
        assert_eq!(public_address("[::1]:0", 5000, 0), "[::1]:5000");
        assert_eq!(public_address("https://x.org:9", 5000, 0), "https://x.org:5000");
    }

    #[tokio::test]
    async fn dual_stack_listener_takes_ipv4_and_ipv6() {
        let listener = dual_stack(0).unwrap();
        let port = listener.local_addr().unwrap().port();
        for target in ["127.0.0.1", "::1"] {
            let (client, accepted) = tokio::join!(tokio::net::TcpStream::connect((target, port)), listener.accept());
            assert!(client.is_ok() && accepted.is_ok(), "no connection from {target}");
        }
    }
}
