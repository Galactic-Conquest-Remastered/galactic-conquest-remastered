//! The battle reconciler: compares the battle the campaign is fighting with the one that is hosted,
//! and launches, reports, or tears down to make them agree.

mod docker;
mod queue;
mod shell;
mod staging;

use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use gc_content::Content;
use gc_domain::{Campaign, Command, HostStatus, Phase, Report};
use gc_protocol::BattleTicket;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tracing::{info, warn};

pub use docker::{BollardPort, ContainerSpec, DockerEngine, DockerPort, DockerSettings};
pub use queue::{LaunchError, LaunchId, Launched, Order, ShellQueue};
pub use shell::{Shell, ShellError, StartError};
pub use staging::Staging;

use crate::ids::{random_hex, random_token};
use crate::inbox::Request;
use crate::ingest::Ingest;
use crate::link::{self, Dialer};

/// Random bytes in a match key, which names a match in the plugin's events.
const MATCH_KEY_BYTES: usize = 16;
/// Random bytes in the ingest secret the plugin signs events with; 256 bits rule out guessing.
const INGEST_SECRET_BYTES: usize = 32;
/// Random bytes in a battle server password (24 base64 characters); shorter is easier to guess.
const PASSWORD_BYTES: usize = 18;
/// Random bytes in a join ticket nonce.
const NONCE_BYTES: usize = 16;

/// Who runs battle servers for this process.
#[derive(Debug, Clone)]
pub enum BattleHost {
    /// Nobody: Kyber is off, and the host reports results by hand.
    Manual,
    /// The desktop shell runs a listen server in the host's game, through one ordered queue.
    Shell(ShellQueue),
    /// Kyber containers on this machine's Docker engine, through the same ordered queue.
    Docker(ShellQueue),
    /// Battles cannot be hosted; each launch fails with this reason.
    Unavailable(String),
}

/// Identifies one battle: the turn, the planet, and the stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BattleKey(String);

impl BattleKey {
    /// The key of the battle the campaign is fighting, if any.
    fn of(campaign: &Campaign) -> Option<(BattleKey, bool)> {
        let Phase::Battle { fight, host, .. } = &campaign.turn().phase else {
            return None;
        };
        let key = BattleKey(format!("{}:{}:{:?}", campaign.turn().number, fight.planet, fight.stage));
        Some((key, *host == HostStatus::Starting))
    }
}

impl std::fmt::Display for BattleKey {
    /// Renders `turn:planet:stage`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// A launched battle server and its secrets.
#[derive(Debug)]
struct Launch {
    id: LaunchId,
    queue: ShellQueue,
    armed: gc_battle::Armed,
    password: String,
    nonce: String,
    ticket: Option<BattleTicket>,
    /// The loopback port a dedicated container publishes for the plugin link.
    link_port: Option<u16>,
    /// Dials the container's plugin link while the battle runs; dropping it stops the dialing.
    dialer: Option<Dialer>,
}

/// Where the hosted battle stands.
#[derive(Debug, Default)]
enum Slot {
    /// No battle.
    #[default]
    Idle,
    /// Waiting for the client's move animations before launching.
    Waiting { key: BattleKey, at: Instant },
    /// The host is starting the server.
    Launching { key: BattleKey, launch: Launch },
    /// The server runs (or the battle needs no server).
    Live { key: BattleKey, launch: Option<Launch> },
    /// The launch failed; the host may ask again.
    Failed { key: BattleKey },
}

impl Slot {
    /// The battle this slot is about.
    fn key(&self) -> Option<&BattleKey> {
        match self {
            Slot::Idle => None,
            Slot::Waiting { key, .. } | Slot::Launching { key, .. } | Slot::Live { key, .. } | Slot::Failed { key } => Some(key),
        }
    }
}

/// Where a launch reports to: the plugin ingest and link ports, and the campaign's inboxes.
#[derive(Debug)]
pub struct Reporting {
    ingest: Arc<Ingest>,
    ports: PluginPorts,
    events: mpsc::WeakSender<Request>,
    launched: mpsc::UnboundedSender<Launched>,
}

impl Reporting {
    /// Plugin events for armed matches go to `events`; finished launches go to `launched`.
    #[must_use]
    pub fn new(
        ingest: Arc<Ingest>,
        ports: PluginPorts,
        events: mpsc::WeakSender<Request>,
        launched: mpsc::UnboundedSender<Launched>,
    ) -> Self {
        Self { ingest, ports, events, launched }
    }
}

/// The loopback ports a plugin beside this process reaches the master on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PluginPorts {
    /// Result events over HTTP.
    pub ingest: u16,
    /// The chat link.
    pub link: u16,
}

/// One campaign's battle hosting.
#[derive(Debug)]
pub struct Battles {
    host: BattleHost,
    reporting: Reporting,
    max_players: u32,
    slot: Slot,
}

impl Battles {
    /// Starts with no battle; `max_players` is Kyber's player cap.
    #[must_use]
    pub fn new(host: BattleHost, reporting: Reporting, max_players: u32) -> Self {
        Self { host, reporting, max_players, slot: Slot::Idle }
    }

    /// Brings the slot in line with the campaign; `wait_ms` is the animation time before a new battle launches.
    pub fn reconcile(&mut self, campaign: &Campaign, wait_ms: u64) {
        let wanted = BattleKey::of(campaign);
        if self.slot.key() != wanted.as_ref().map(|(key, _)| key) {
            self.teardown();
        }
        let Some((key, starting)) = wanted else {
            return;
        };
        let retry = starting && matches!(self.slot, Slot::Live { .. } | Slot::Failed { .. });
        if retry {
            self.teardown();
        }
        if matches!(self.slot, Slot::Idle) {
            let wait = if retry { Duration::ZERO } else { Duration::from_millis(wait_ms) };
            self.slot = Slot::Waiting { key, at: Instant::now() + wait };
        }
    }

    /// When the waiting battle is due to launch.
    #[must_use]
    pub fn wake(&self) -> Option<Instant> {
        match &self.slot {
            Slot::Waiting { at, .. } => Some(*at),
            _ => None,
        }
    }

    /// Launches a due battle; returns a command for the campaign when the outcome is already known.
    pub fn launch(&mut self, campaign: &Campaign, content: &Content) -> Option<Command> {
        let Slot::Waiting { key, at } = &self.slot else {
            return None;
        };
        if *at > Instant::now() {
            return None;
        }
        let key = key.clone();
        let Phase::Battle { fight, .. } = &campaign.turn().phase else {
            return None;
        };
        if campaign.meta().settings.debug_skip_battles {
            info!(battle = %key, "battle.auto_resolve");
            self.slot = Slot::Live { key, launch: None };
            return Some(Command::ReportBattle { winner: campaign.debug_winner(fight), report: Report::default() });
        }
        match self.host.clone() {
            BattleHost::Manual => {
                self.slot = Slot::Live { key, launch: None };
                None
            }
            BattleHost::Unavailable(reason) => Some(self.fail(key, reason)),
            BattleHost::Shell(queue) => self.launch_on_queue(Due { campaign, content, key, queue, container: false }),
            BattleHost::Docker(queue) => self.launch_on_queue(Due { campaign, content, key, queue, container: true }),
        }
    }

    /// Plans the battle, arms the ingest, and queues the server start (a container gets a listening link).
    fn launch_on_queue(&mut self, due: Due<'_>) -> Option<Command> {
        let link_port = if due.container {
            match free_loopback_port() {
                Ok(port) => Some(port),
                Err(err) => return Some(self.fail(due.key, format!("No free port for the battle link: {err}"))),
            }
        } else {
            None
        };
        let keys = gc_battle::Keys { match_key: random_hex(MATCH_KEY_BYTES), secret: random_hex(INGEST_SECRET_BYTES) };
        let ports = self.reporting.ports;
        let host =
            gc_battle::Host { ingest_port: ports.ingest, link: link_port.map_or(gc_battle::Link::Dial(ports.link), gc_battle::Link::Listen), max_players: Some(self.max_players) };
        let plan = match gc_battle::plan(due.campaign, due.content, host, keys) {
            Ok(plan) => plan,
            Err(err) => return Some(self.fail(due.key, err.to_string())),
        };
        for faction in &plan.missing_factions {
            warn!(battle = %due.key, faction = %faction, "battle.plan.faction_missing");
        }
        let password = random_token(PASSWORD_BYTES);
        self.reporting.ingest.arm(&plan.armed.match_key, &plan.armed.secret, self.reporting.events.clone());
        let order = Order { spec: plan.spec, password: password.clone(), lua: plan.plugin.to_lua(), link_port };
        let id = due.queue.start(order, &self.reporting.launched);
        info!(battle = %due.key, "battle.launch.started");
        let launch = Launch { id, queue: due.queue, armed: plan.armed, password, nonce: random_token(NONCE_BYTES), ticket: None, link_port, dialer: None };
        self.slot = Slot::Launching { key: due.key, launch };
        None
    }

    /// Marks the battle failed and returns the status to record.
    fn fail(&mut self, key: BattleKey, message: String) -> Command {
        warn!(battle = %key, reason = %message, "battle.launch.failed");
        self.slot = Slot::Failed { key };
        Command::SetBattleHost(HostStatus::Failed { message })
    }

    /// Takes a launch result; returns the host status to record when it is still the current battle.
    /// A result for a launch that was torn down is dropped; its cleanup is already queued.
    pub fn launched(&mut self, launched: Launched) -> Option<Command> {
        let Slot::Launching { launch, .. } = &self.slot else {
            return None;
        };
        if launch.id != launched.launch {
            return None;
        }
        let Slot::Launching { key, mut launch } = std::mem::take(&mut self.slot) else {
            return None;
        };
        match launched.outcome {
            Ok(started) => {
                let server_id = started.server_id;
                if let Some(kept) = started.kept_password {
                    // The host moved its running server to this map; joiners need the password it started with.
                    launch.password = kept;
                }
                info!(battle = %key, server_id = %server_id, "battle.launch.ready");
                if let Some(port) = launch.link_port {
                    let hello = gc_battle::link::Hello { match_key: launch.armed.match_key.clone(), secret: launch.armed.secret.clone() };
                    launch.dialer = Some(link::dial(SocketAddr::from((Ipv4Addr::LOCALHOST, port)), hello, self.reporting.events.clone()));
                }
                launch.ticket = Some(BattleTicket {
                    server_id: server_id.clone(),
                    password: launch.password.clone(),
                    nonce: launch.nonce.clone(),
                });
                self.slot = Slot::Live { key, launch: Some(launch) };
                Some(Command::SetBattleHost(HostStatus::Ready { server_id }))
            }
            Err(err) => {
                self.release(&launch);
                Some(self.fail(key, err.to_string()))
            }
        }
    }

    /// The join ticket for the running server.
    #[must_use]
    pub fn ticket(&self) -> Option<&BattleTicket> {
        match &self.slot {
            Slot::Live { launch: Some(launch), .. } => launch.ticket.as_ref(),
            _ => None,
        }
    }

    /// The armed match an event must belong to.
    #[must_use]
    pub fn armed(&self) -> Option<&gc_battle::Armed> {
        match &self.slot {
            Slot::Launching { launch, .. } | Slot::Live { launch: Some(launch), .. } => Some(&launch.armed),
            _ => None,
        }
    }

    /// Disarms any hosted battle and queues its cleanup, which runs after a start still in progress.
    pub fn teardown(&mut self) {
        match std::mem::take(&mut self.slot) {
            Slot::Launching { launch, .. } | Slot::Live { launch: Some(launch), .. } => self.release(&launch),
            Slot::Idle | Slot::Waiting { .. } | Slot::Live { launch: None, .. } | Slot::Failed { .. } => {}
        }
    }

    /// Disarms a launch and queues the stop of its server and the deletion of its config.
    fn release(&self, launch: &Launch) {
        self.reporting.ingest.disarm(&launch.armed.match_key);
        launch.queue.release(launch.id);
    }
}

/// A battle due to launch on the shell.
struct Due<'a> {
    campaign: &'a Campaign,
    content: &'a Content,
    key: BattleKey,
    queue: ShellQueue,
    container: bool,
}

/// A port nothing on loopback listens on right now, for the plugin link a container publishes.
fn free_loopback_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

/// The staging target for local hosting: `GC_LOCAL_PLUGIN_DIR`, else `<workRoot>/local`.
#[must_use]
pub fn local_staging(local_dir: Option<&str>, work_root: &Path, source: Option<PathBuf>) -> Staging {
    let target = local_dir.filter(|dir| !dir.trim().is_empty()).map_or_else(|| work_root.join("local"), PathBuf::from);
    Staging::new(source, target)
}
