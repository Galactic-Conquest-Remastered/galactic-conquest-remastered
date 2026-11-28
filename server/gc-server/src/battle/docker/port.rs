//! The Docker engine as a small port, with the bollard adapter. The engine logic in the parent
//! module talks only to the port, so tests run it against a fake.

use std::collections::HashMap;
use std::fmt::Debug;

use bollard::Docker;
use bollard::models::{ContainerCreateBody, HostConfig, PortBinding};
use bollard::query_parameters::{
    CreateContainerOptionsBuilder, CreateImageOptionsBuilder, ListContainersOptionsBuilder, LogsOptionsBuilder,
    RemoveContainerOptionsBuilder, StopContainerOptionsBuilder,
};
use futures_util::StreamExt as _;
use futures_util::future::BoxFuture;
use tokio::sync::mpsc;

/// Log lines buffered between the engine's log follower and the readiness wait.
const LOG_LINES: usize = 256;

/// What to run: one Kyber server container.
#[derive(Debug, Clone)]
pub struct ContainerSpec {
    /// Container name.
    pub name: String,
    /// Image to run.
    pub image: String,
    /// `NAME=value` environment entries; they hold secrets.
    pub env: Vec<String>,
    /// `host:container:mode` bind mounts.
    pub binds: Vec<String>,
    /// Label key and value that mark the container as ours.
    pub label: (String, String),
    /// A TCP port published on the host's loopback only, the same number on both sides.
    pub publish: Option<u16>,
}

/// The container operations the battle host needs. Errors are plain text, already free of secrets.
pub trait DockerPort: Send + Sync + Debug {
    /// Succeeds when the engine answers.
    fn ping(&self) -> BoxFuture<'_, Result<(), String>>;
    /// Makes `image` available locally, pulling it when `pull` is set (a failed pull is fine when a copy exists).
    fn ensure_image<'a>(&'a self, image: &'a str, pull: bool) -> BoxFuture<'a, Result<(), String>>;
    /// Creates and starts a container; returns its id.
    fn run(&self, spec: ContainerSpec) -> BoxFuture<'_, Result<String, String>>;
    /// Follows a container's output as lines until it ends or the receiver is dropped.
    fn logs(&self, id: &str) -> mpsc::Receiver<String>;
    /// Stops and force-removes a container; missing containers are fine.
    fn remove<'a>(&'a self, id: &'a str, stop_seconds: i32) -> BoxFuture<'a, ()>;
    /// Removes every container carrying the label.
    fn remove_labeled<'a>(&'a self, key: &'a str, value: &'a str, stop_seconds: i32) -> BoxFuture<'a, ()>;
}

/// The local Docker engine through bollard.
#[derive(Debug, Clone)]
pub struct BollardPort {
    docker: Docker,
}

impl BollardPort {
    /// Connects to the engine named by `DOCKER_HOST`, or the platform default socket. Lazy: an
    /// unreachable engine shows up at the first call.
    ///
    /// # Errors
    /// Fails when the connection settings are invalid.
    pub fn connect() -> Result<Self, String> {
        Docker::connect_with_local_defaults().map(|docker| Self { docker }).map_err(|err| err.to_string())
    }
}

impl DockerPort for BollardPort {
    /// Pings the engine.
    fn ping(&self) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async move { self.docker.ping().await.map(|_| ()).map_err(|err| format!("Docker is not reachable: {err}")) })
    }

    /// Pulls (or finds) the image.
    fn ensure_image<'a>(&'a self, image: &'a str, pull: bool) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let present = self.docker.inspect_image(image).await.is_ok();
            if !pull {
                return if present { Ok(()) } else { Err(format!("Docker image {image} is not present and kyber.pull is off")) };
            }
            let options = CreateImageOptionsBuilder::new().from_image(image).build();
            let mut progress = self.docker.create_image(Some(options), None, None);
            while let Some(step) = progress.next().await {
                if let Err(err) = step {
                    return if present {
                        tracing::warn!(image, error = %err, "battle.docker.pull_failed_using_local");
                        Ok(())
                    } else {
                        Err(format!("Could not pull Docker image {image}: {err}"))
                    };
                }
            }
            Ok(())
        })
    }

    /// Creates and starts the container.
    fn run(&self, spec: ContainerSpec) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move {
            let host_config = HostConfig {
                binds: Some(spec.binds.clone()),
                port_bindings: spec.publish.map(|port| {
                    HashMap::from([(
                        format!("{port}/tcp"),
                        Some(vec![PortBinding { host_ip: Some("127.0.0.1".to_owned()), host_port: Some(port.to_string()) }]),
                    )])
                }),
                ..HostConfig::default()
            };
            let body = ContainerCreateBody {
                image: Some(spec.image.clone()),
                env: Some(spec.env.clone()),
                labels: Some(HashMap::from([spec.label.clone()])),
                exposed_ports: spec.publish.map(|port| vec![format!("{port}/tcp")]),
                host_config: Some(host_config),
                ..ContainerCreateBody::default()
            };
            let options = CreateContainerOptionsBuilder::new().name(&spec.name).build();
            let created = self
                .docker
                .create_container(Some(options), body)
                .await
                .map_err(|err| format!("Could not create the battle container: {err}"))?;
            if let Err(err) = self.docker.start_container(&created.id, None).await {
                self.remove(&created.id, 0).await;
                return Err(format!("Could not start the battle container: {err}"));
            }
            Ok(created.id)
        })
    }

    /// Streams the container's output, one line at a time.
    fn logs(&self, id: &str) -> mpsc::Receiver<String> {
        let (lines, received) = mpsc::channel(LOG_LINES);
        let docker = self.docker.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            let options = LogsOptionsBuilder::new().follow(true).stdout(true).stderr(true).tail("100").build();
            let mut output = docker.logs(&id, Some(options));
            let mut pending = String::new();
            while let Some(Ok(chunk)) = output.next().await {
                pending.push_str(&String::from_utf8_lossy(&chunk.into_bytes()));
                while let Some(end) = pending.find('\n') {
                    let line: String = pending.drain(..=end).collect();
                    if lines.send(line.trim_end().to_owned()).await.is_err() {
                        return;
                    }
                }
            }
        });
        received
    }

    /// Stops and removes the container.
    fn remove<'a>(&'a self, id: &'a str, stop_seconds: i32) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let stop = StopContainerOptionsBuilder::new().t(stop_seconds).build();
            // A stopped or missing container is what we want; the remove reports real trouble.
            let _ = self.docker.stop_container(id, Some(stop)).await;
            let force = RemoveContainerOptionsBuilder::new().force(true).build();
            if let Err(err) = self.docker.remove_container(id, Some(force)).await
                && !err.to_string().contains("No such container")
            {
                tracing::warn!(error = %err, "battle.docker.remove_failed");
            }
        })
    }

    /// Removes the labelled containers.
    fn remove_labeled<'a>(&'a self, key: &'a str, value: &'a str, stop_seconds: i32) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let filters = HashMap::from([("label".to_owned(), vec![format!("{key}={value}")])]);
            let options = ListContainersOptionsBuilder::new().all(true).filters(&filters).build();
            match self.docker.list_containers(Some(options)).await {
                Ok(found) => {
                    for id in found.into_iter().filter_map(|container| container.id) {
                        self.remove(&id, stop_seconds).await;
                    }
                }
                Err(err) => tracing::warn!(error = %err, "battle.docker.list_failed"),
            }
        })
    }
}
