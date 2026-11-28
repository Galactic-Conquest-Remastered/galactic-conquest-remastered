//! The desktop shell host: asks the Tauri app on loopback to run a listen server in the host's game.

use std::path::Path;
use std::time::Duration;

use gc_battle::BattleSpec;
use serde::{Deserialize, Serialize};

use crate::battle::queue::Started;
use crate::config::{Secret, is_loopback};

/// Extra seconds the HTTP call waits beyond the shell's own ready timeout.
const CALL_SLACK_SECONDS: u64 = 15;
/// How long a stop may take. The shell answers a stop at once after its current call, so this only
/// bounds a hung shell; a shorter one could give up on a stop that is still queued behind a start.
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a shell host cannot be built.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ShellError {
    /// No shell URL was configured.
    #[error("Local hosting needs the desktop shell (GC_SHELL_BATTLE_URL is not set)")]
    MissingUrl,
    /// The URL is not plain http on this machine.
    #[error("The desktop shell URL must be http on loopback")]
    NotLoopback,
    /// No shell token was configured, so the shell would refuse every call.
    #[error("Local hosting needs the desktop shell token (GC_SHELL_TOKEN is not set)")]
    MissingToken,
}

/// Why the shell did not start a server.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum StartError {
    /// The shell could not be reached.
    #[error("The desktop shell is unavailable: {0}")]
    Unreachable(String),
    /// The shell answered with an error, already stripped of the password.
    #[error("{0}")]
    Refused(String),
}

/// `POST /battle/start` body.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartBody<'a> {
    name: &'a str,
    map: &'a str,
    mode: &'a str,
    password: &'a str,
    max_players: u32,
    ready_timeout_seconds: u64,
    mods: &'a [gc_battle::ModRef],
    #[serde(skip_serializing_if = "Option::is_none")]
    plugin_dir: Option<String>,
}

/// `POST /battle/start` reply.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartReply {
    #[serde(default)]
    server_id: Option<String>,
    /// Set when the host reused its running server, which keeps the password it started with.
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// The shell endpoint, its token, and the HTTP client.
#[derive(Debug, Clone)]
pub struct Shell {
    url: String,
    token: Secret,
    client: reqwest::Client,
    ready_timeout_seconds: u64,
}

impl Shell {
    /// Builds a shell host for a loopback `http` URL that requires `token`; the battle password must
    /// not leave the machine.
    ///
    /// # Errors
    /// Fails when the URL is missing or not loopback, or the token is missing.
    pub fn new(url: Option<&str>, token: Option<Secret>, ready_timeout_seconds: u64) -> Result<Self, ShellError> {
        let url = url.ok_or(ShellError::MissingUrl)?;
        let host = url.strip_prefix("http://").and_then(|rest| rest.split('/').next()).map(host_without_port);
        if !host.is_some_and(is_loopback) {
            return Err(ShellError::NotLoopback);
        }
        let token = token.ok_or(ShellError::MissingToken)?;
        Ok(Self { url: url.trim_end_matches('/').to_owned(), token, client: reqwest::Client::new(), ready_timeout_seconds })
    }

    /// Starts a listen server (or moves the host's running one to this map) and returns it.
    ///
    /// # Errors
    /// Returns [`StartError`] when the shell is unreachable or refuses.
    pub async fn start(&self, spec: &BattleSpec, password: &str, plugin_dir: Option<&Path>) -> Result<Started, StartError> {
        let body = StartBody {
            name: &spec.server_name,
            map: &spec.map,
            mode: &spec.mode,
            password,
            max_players: spec.max_players,
            ready_timeout_seconds: self.ready_timeout_seconds,
            mods: &spec.mods,
            plugin_dir: plugin_dir.map(|dir| dir.display().to_string()),
        };
        let response = self
            .client
            .post(format!("{}/battle/start", self.url))
            .bearer_auth(self.token.expose())
            .timeout(Duration::from_secs(self.ready_timeout_seconds + CALL_SLACK_SECONDS))
            .json(&body)
            .send()
            .await
            .map_err(|err| StartError::Unreachable(err.without_url().to_string()))?;
        let status = response.status();
        let reply: StartReply = response.json().await.unwrap_or_default();
        if let Some(id) = reply.server_id.filter(|id| status.is_success() && !id.trim().is_empty()) {
            let kept_password = reply.password.filter(|kept| !kept.is_empty());
            return Ok(Started { server_id: id, kept_password });
        }
        let message = reply.error.unwrap_or_else(|| format!("Shell battle start failed ({})", status.as_u16()));
        Err(StartError::Refused(message.replace(password, "***")))
    }

    /// Tells the shell the battle is over.
    pub async fn stop(&self) {
        let sent = self
            .client
            .post(format!("{}/battle/stop", self.url))
            .bearer_auth(self.token.expose())
            .timeout(STOP_TIMEOUT)
            .json(&serde_json::Map::new())
            .send()
            .await;
        if let Err(err) = sent {
            tracing::warn!(error = %err.without_url(), "battle.shell.stop.failed");
        }
    }
}

/// `host` from `host:port` or `[v6]:port`.
fn host_without_port(authority: &str) -> &str {
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next().unwrap_or_default();
    }
    authority.split(':').next().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A shell token for tests.
    fn token() -> Secret {
        Secret::new("shell-token")
    }

    #[test]
    fn only_loopback_http_is_accepted() {
        assert!(Shell::new(Some("http://127.0.0.1:4100"), Some(token()), 90).is_ok());
        assert!(Shell::new(Some("http://[::1]:4100/"), Some(token()), 90).is_ok());
        assert_eq!(Shell::new(Some("http://10.0.0.2:4100"), Some(token()), 90).unwrap_err(), ShellError::NotLoopback);
        assert_eq!(Shell::new(Some("https://127.0.0.1:4100"), Some(token()), 90).unwrap_err(), ShellError::NotLoopback);
        assert_eq!(Shell::new(None, Some(token()), 90).unwrap_err(), ShellError::MissingUrl);
    }

    #[test]
    fn a_shell_without_a_token_is_refused() {
        assert_eq!(Shell::new(Some("http://127.0.0.1:4100"), None, 90).unwrap_err(), ShellError::MissingToken);
    }
}
