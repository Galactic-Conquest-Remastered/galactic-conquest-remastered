//! Battle results from the gc-conquest plugin: a loopback-only listener and the per-match secrets it checks.

use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};

use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tracing::warn;

use crate::ids::secrets_match;
use crate::inbox::Request;

/// Header carrying the match secret.
pub const SECRET_HEADER: &str = "x-gc-secret";
/// Largest accepted event body.
const MAX_EVENT_BYTES: usize = 256 * 1024;

/// An armed match: its secret and the campaign that owns it.
#[derive(Debug, Clone)]
struct Armed {
    secret: String,
    campaign: mpsc::WeakSender<Request>,
}

/// Armed matches by match key.
#[derive(Debug, Default)]
pub struct Ingest {
    armed: Mutex<HashMap<String, Armed>>,
}

impl Ingest {
    /// Accepts events for `match_key` signed with `secret`, routed to `campaign`.
    pub fn arm(&self, match_key: &str, secret: &str, campaign: mpsc::WeakSender<Request>) {
        self.lock().insert(match_key.to_owned(), Armed { secret: secret.to_owned(), campaign });
    }

    /// Stops accepting events for `match_key`.
    pub fn disarm(&self, match_key: &str) {
        self.lock().remove(match_key);
    }

    /// The campaign for an event when the key is armed and the secret matches.
    pub(crate) fn route(&self, match_key: &str, secret: Option<&str>) -> Option<mpsc::WeakSender<Request>> {
        let armed = self.lock();
        let entry = armed.get(match_key)?;
        secret.is_some_and(|secret| secrets_match(secret, &entry.secret)).then(|| entry.campaign.clone())
    }

    /// The table, surviving a panicked holder.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Armed>> {
        self.armed.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Binds `127.0.0.1` on a free port and serves `POST /gc/kyber/event`; returns the port.
///
/// # Errors
/// Fails when the port cannot be bound.
pub async fn serve(ingest: Arc<Ingest>) -> anyhow::Result<u16> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).await?;
    let port = listener.local_addr()?.port();
    let app = Router::new()
        .route("/gc/kyber/event", post(receive))
        .layer(DefaultBodyLimit::max(MAX_EVENT_BYTES))
        .with_state(ingest);
    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            warn!(error = %err, "ingest.listener.stopped");
        }
    });
    Ok(port)
}

/// Checks the secret and forwards a plugin event to its campaign.
async fn receive(State(ingest): State<Arc<Ingest>>, headers: HeaderMap, body: Bytes) -> StatusCode {
    let Ok(text) = std::str::from_utf8(&body) else {
        return StatusCode::BAD_REQUEST;
    };
    let Ok(event) = gc_battle::parse(text) else {
        return StatusCode::BAD_REQUEST;
    };
    let secret = headers.get(SECRET_HEADER).and_then(|value| value.to_str().ok());
    let Some(campaign) = ingest.route(&event.match_key, secret) else {
        return StatusCode::UNAUTHORIZED;
    };
    let Some(campaign) = campaign.upgrade() else {
        return StatusCode::SERVICE_UNAVAILABLE;
    };
    match campaign.send(Request::PluginEvent { event: Box::new(event) }).await {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_route_only_with_the_armed_secret() {
        let ingest = Ingest::default();
        let (campaign, _inbox) = mpsc::channel(1);
        ingest.arm("k", "s", campaign.downgrade());
        assert!(ingest.route("k", Some("s")).is_some());
        assert!(ingest.route("k", Some("x")).is_none());
        assert!(ingest.route("k", None).is_none());
        ingest.disarm("k");
        assert!(ingest.route("k", Some("s")).is_none());
    }
}
