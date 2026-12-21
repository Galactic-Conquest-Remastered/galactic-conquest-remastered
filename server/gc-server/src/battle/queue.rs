//! One ordered queue of desktop shell calls: plugin writes, starts, stops, and clears run in the order
//! they were issued, and cleaning up a launch never touches a newer one.
//!
//! The shell serves one request at a time, its stop ends whatever server runs, and every launch writes
//! the same plugin folder. So the calls of every campaign go through this one task.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use gc_battle::BattleSpec;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tracing::{debug, warn};

use super::docker::DockerEngine;
use super::shell::{Shell, StartError};
use super::staging::Staging;

/// One launch through the queue; unique within the process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct LaunchId(u64);

/// Why a battle server did not start.
#[derive(Debug, thiserror::Error)]
pub enum LaunchError {
    /// The plugin folder could not be written.
    #[error("Could not stage the battle plugin: {0:#}")]
    Stage(anyhow::Error),
    /// The shell could not start the server.
    #[error(transparent)]
    Shell(#[from] StartError),
    /// The queue stopped before the launch ran.
    #[error("The battle host is shutting down")]
    Closed,
    /// Another campaign's battle server is still running; this one can start once that battle ends.
    #[error("Another campaign's battle is running on this host; retry when it ends")]
    Busy,
}

/// A finished launch: its started server, or why it failed.
#[derive(Debug)]
pub struct Launched {
    pub(super) launch: LaunchId,
    pub(super) outcome: Result<Started, LaunchError>,
}

/// A battle server that is up: its Kyber server id, and its password when the host reused a running server (a
/// level change keeps the password that server started with, so joiners need that one, not the launch's).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub server_id: String,
    pub kept_password: Option<String>,
}

impl Started {
    /// A server started for this launch, with the launch's own password.
    #[must_use]
    pub fn fresh(server_id: String) -> Self {
        Self { server_id, kept_password: None }
    }
}

/// What a launch needs: the server spec, its password, and the plugin config.
#[derive(Debug)]
pub struct Order {
    /// The server spec.
    pub spec: BattleSpec,
    /// The server password.
    pub password: String,
    /// The plugin config as Lua.
    pub lua: String,
    /// The loopback port a dedicated container publishes for the plugin link; `None` on the shell.
    pub link_port: Option<u16>,
}

/// One queued shell call.
#[derive(Debug)]
enum Job {
    /// Writes the plugin config and starts a server; the result goes to `done`.
    Start { launch: LaunchId, order: Box<Order>, done: mpsc::UnboundedSender<Launched> },
    /// Stops the launch's server and deletes its config, unless a newer launch has begun.
    Release { launch: LaunchId },
}

/// The address of the queue task; cloning shares the task.
#[derive(Debug, Clone)]
pub struct ShellQueue {
    jobs: mpsc::UnboundedSender<Job>,
    next: Arc<AtomicU64>,
}

impl ShellQueue {
    /// Starts the queue task for one shell and plugin folder. The task ends after the last clone is
    /// dropped and every queued call has run.
    #[must_use]
    pub fn spawn(shell: Shell, staging: Staging) -> (Self, JoinHandle<()>) {
        Self::spawn_engine(Engine::Shell(shell), staging)
    }

    /// Starts the queue task for a Docker engine and the folder mounted into its containers.
    #[must_use]
    pub fn spawn_docker(engine: DockerEngine, staging: Staging) -> (Self, JoinHandle<()>) {
        Self::spawn_engine(Engine::Docker(Box::new(engine)), staging)
    }

    /// Starts the queue task over either kind of battle server.
    fn spawn_engine(engine: Engine, staging: Staging) -> (Self, JoinHandle<()>) {
        let (jobs, inbox) = mpsc::unbounded_channel();
        let task = tokio::spawn(Worker { engine, staging, current: None, owner: None }.run(inbox));
        (Self { jobs, next: Arc::new(AtomicU64::new(1)) }, task)
    }

    /// Queues a launch; its result is sent to `done`.
    #[must_use = "the id is what releases the launch"]
    pub fn start(&self, order: Order, done: &mpsc::UnboundedSender<Launched>) -> LaunchId {
        let launch = LaunchId(self.next.fetch_add(1, Ordering::Relaxed));
        let job = Job::Start { launch, order: Box::new(order), done: done.clone() };
        if let Err(mpsc::error::SendError(Job::Start { done, .. })) = self.jobs.send(job) {
            let _ = done.send(Launched { launch, outcome: Err(LaunchError::Closed) });
        }
        launch
    }

    /// Queues the cleanup of a launch: after its start finishes, its server is stopped and its config
    /// deleted, unless a newer launch has begun by then.
    pub fn release(&self, launch: LaunchId) {
        if self.jobs.send(Job::Release { launch }).is_err() {
            warn!(launch = launch.0, "battle.queue.release.dropped");
        }
    }
}

/// What runs the battle server.
enum Engine {
    /// The desktop shell's listen server.
    Shell(Shell),
    /// A Kyber container.
    Docker(Box<DockerEngine>),
}

impl Engine {
    /// Starts a server and returns it.
    async fn start(&mut self, order: &Order, plugin_dir: &Path) -> Result<Started, StartError> {
        match self {
            Engine::Shell(shell) => shell.start(&order.spec, &order.password, Some(plugin_dir)).await,
            Engine::Docker(engine) => match order.link_port {
                Some(port) => engine.start(&order.spec, &order.password, plugin_dir, port).await.map(Started::fresh),
                None => Err(StartError::Refused("A battle container needs a plugin link port".to_owned())),
            },
        }
    }

    /// Stops the running server.
    async fn stop(&mut self) {
        match self {
            Engine::Shell(shell) => shell.stop().await,
            Engine::Docker(engine) => engine.stop().await,
        }
    }
}

/// The task's state: the server engine, the folder, and the newest launch with whether its server runs.
struct Worker {
    engine: Engine,
    staging: Staging,
    current: Option<(LaunchId, bool)>,
    /// Where the running server's campaign hears about its launches; another campaign may not replace that server.
    owner: Option<mpsc::UnboundedSender<Launched>>,
}

impl Worker {
    /// Runs queued calls in order until every sender is gone.
    async fn run(mut self, mut inbox: mpsc::UnboundedReceiver<Job>) {
        while let Some(job) = inbox.recv().await {
            match job {
                Job::Start { launch, order, done } => {
                    let busy = matches!(self.current, Some((_, true))) && self.owner.as_ref().is_some_and(|owner| !owner.same_channel(&done));
                    let outcome = if busy { Err(LaunchError::Busy) } else { self.start(launch, *order).await };
                    if outcome.is_ok() {
                        self.owner = Some(done.clone());
                    }
                    let _ = done.send(Launched { launch, outcome });
                }
                Job::Release { launch } => self.release(launch).await,
            }
        }
    }

    /// Makes `launch` the newest, writes its config, and starts its server.
    async fn start(&mut self, launch: LaunchId, order: Order) -> Result<Started, LaunchError> {
        self.current = Some((launch, false));
        let staging = self.staging.clone();
        let lua = order.lua.clone();
        let written = tokio::task::spawn_blocking(move || staging.write(&lua)).await;
        match written {
            Ok(Ok(())) => {}
            Ok(Err(err)) => return Err(LaunchError::Stage(err)),
            Err(err) => return Err(LaunchError::Stage(anyhow::Error::new(err))),
        }
        let started = self.engine.start(&order, self.staging.target()).await?;
        self.current = Some((launch, true));
        Ok(started)
    }

    /// Clears the staged match files before stopping or idling the server, then stops it when running.
    async fn release(&mut self, launch: LaunchId) {
        let Some((newest, running)) = self.current.filter(|(newest, _)| *newest == launch) else {
            debug!(launch = launch.0, "battle.queue.release.superseded");
            return;
        };
        self.current = None;
        self.owner = None;
        // Clear `gc-config.lua` before `engine.stop()`: a persistent host reloads on stop, and Lua would otherwise
        // reload the ended match's config (or hold `gc-config.lua` open while Windows tries to delete it).
        let staging = self.staging.clone();
        if let Err(err) = tokio::task::spawn_blocking(move || staging.clear()).await {
            warn!(launch = newest.0, error = %err, "battle.queue.clear.failed");
        }
        if running {
            self.engine.stop().await;
        }
    }
}
