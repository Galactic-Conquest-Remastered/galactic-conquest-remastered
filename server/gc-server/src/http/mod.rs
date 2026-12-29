//! The public HTTP surface: routes, JSON errors, per-address rate limits, and the cleartext policy.

mod content;
mod host_auth;
mod limits;
mod routes;
mod ws;

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{HeaderName, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Router};
use gc_content::Content;
use gc_protocol::{ErrorBody, MAX_CLIENT_FRAME_BYTES};
use tower_http::cors::CorsLayer;
use tower_http::timeout::TimeoutLayer;

use crate::actor::Handle;
use crate::auth::{AuthError, BOOTSTRAP_HEADER, HostAuth};
use crate::config::Secret;
use crate::inbox::Denied;
use limits::Gate;
pub use limits::{Limiter, Limits};

/// Largest request body any route reads.
const MAX_BODY_BYTES: usize = MAX_CLIENT_FRAME_BYTES;
/// Time a request has, from its headers to its response, on every route but the WebSocket. A client
/// that trickles its body is answered 408 and its connection closes, so it cannot hold a connection
/// slot for long. Every route answers well inside this; a much shorter limit could cut off a slow
/// but honest phone link.
const REQUEST_WITHIN: Duration = Duration::from_secs(10);

/// How a request reached the server; set per connection by the listener.
#[derive(Debug, Clone, Copy)]
pub struct Peer {
    /// The remote address.
    pub addr: SocketAddr,
    /// True when the connection is TLS.
    pub tls: bool,
}

impl Peer {
    /// Secrets may travel over TLS, or in cleartext from this machine only.
    #[must_use]
    pub fn may_send_secrets(&self) -> bool {
        self.tls || self.addr.ip().to_canonical().is_loopback()
    }
}

/// Everything the routes share.
#[derive(Debug)]
pub struct App {
    campaigns: BTreeMap<String, Handle>,
    auth: Mutex<HostAuth>,
    content: Arc<Content>,
    join_password: Option<Secret>,
    limits: Limits,
    built_at: Option<i64>,
}

impl App {
    /// Serves `campaigns` with host login `auth` and the content library, with no join password,
    /// the shipped rate limits, and no build time.
    #[must_use]
    pub fn new(campaigns: BTreeMap<String, Handle>, auth: HostAuth, content: Arc<Content>) -> Self {
        Self { campaigns, auth: Mutex::new(auth), content, join_password: None, limits: Limits::default(), built_at: None }
    }

    /// Requires `password` to join, when one is set.
    #[must_use]
    pub fn with_join_password(mut self, password: Option<Secret>) -> Self {
        self.join_password = password;
        self
    }

    /// Reports when the running binary was built (its file time, ms since the epoch).
    #[must_use]
    pub fn with_built_at(mut self, built_at: Option<i64>) -> Self {
        self.built_at = built_at;
        self
    }

    /// The campaign with `id`.
    ///
    /// # Errors
    /// Returns 404 when no such campaign runs here.
    pub fn campaign(&self, id: &str) -> Result<&Handle, ApiError> {
        self.campaigns.get(id).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "no_match", "No such campaign"))
    }

    /// Host login state, surviving a panicked holder.
    pub fn auth(&self) -> std::sync::MutexGuard<'_, HostAuth> {
        self.auth.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A failed request: a status and the JSON error body.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    body: ErrorBody,
}

impl ApiError {
    /// Builds an error.
    #[must_use]
    pub fn new(status: StatusCode, code: &str, message: &str) -> Self {
        Self { status, body: ErrorBody::new(code, message) }
    }

    /// 400 for a body that does not parse.
    #[must_use]
    pub fn bad_body() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_body", "Invalid request body")
    }

    /// 426 when a secret would travel in cleartext.
    #[must_use]
    pub fn tls_required() -> Self {
        Self::new(StatusCode::UPGRADE_REQUIRED, "tls_required", "This request needs TLS")
    }
}

impl IntoResponse for ApiError {
    /// Renders the status and JSON body.
    fn into_response(self) -> Response {
        (self.status, axum::Json(self.body)).into_response()
    }
}

impl From<Denied> for ApiError {
    /// Maps an actor refusal to a status and code.
    fn from(denied: Denied) -> Self {
        let message = denied.to_string();
        let (status, code) = match &denied {
            Denied::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized".to_owned()),
            Denied::Rejected(reason) => (StatusCode::CONFLICT, reject_code(reason)),
            Denied::Singleplayer => (StatusCode::FORBIDDEN, "singleplayer".to_owned()),
            Denied::NoBattle => (StatusCode::NOT_FOUND, "no_battle".to_owned()),
            Denied::NotParticipant => (StatusCode::FORBIDDEN, "not_participant".to_owned()),
            Denied::NotHost => (StatusCode::FORBIDDEN, "not_host".to_owned()),
            Denied::NotLocal => (StatusCode::CONFLICT, "not_local".to_owned()),
            Denied::LoadNeedsSingleplayer => (StatusCode::CONFLICT, "not_singleplayer".to_owned()),
            Denied::NotStarted => (StatusCode::CONFLICT, "not_started".to_owned()),
            Denied::SaveMissing => (StatusCode::NOT_FOUND, "save_missing".to_owned()),
            Denied::BadSaveName => (StatusCode::BAD_REQUEST, "bad_save_name".to_owned()),
            Denied::SaveFailed => (StatusCode::INTERNAL_SERVER_ERROR, "save_failed".to_owned()),
            Denied::TooManySaves => (StatusCode::CONFLICT, "too_many_saves".to_owned()),
            Denied::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "unavailable".to_owned()),
        };
        Self::new(status, &code, &message)
    }
}

impl From<AuthError> for ApiError {
    /// Maps a host auth error to its status and code.
    fn from(err: AuthError) -> Self {
        let status = StatusCode::from_u16(err.status()).unwrap_or(StatusCode::BAD_REQUEST);
        Self::new(status, err.code(), &err.to_string())
    }
}

/// The wire code of a rule rejection, such as `full` or `wrong-phase`.
fn reject_code(reason: &gc_domain::Reject) -> String {
    serde_json::to_value(reason)
        .ok()
        .and_then(|value| value.get("code").and_then(serde_json::Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| "rejected".to_owned())
}

/// Builds the router for every public route. Every route but the WebSocket is cut off after
/// [`REQUEST_WITHIN`]; guarded routes check TLS and their rate limit before the body is read.
pub fn router(app: Arc<App>) -> Router {
    let gate = |gate: Gate| middleware::from_fn_with_state((Arc::clone(&app), gate), guard);
    Router::new()
        .route("/v1/health", get(routes::health))
        .route("/v1/campaigns", get(routes::campaigns))
        .route("/v1/campaigns/:id/info", get(routes::info))
        .route("/v1/campaigns/:id/join", post(routes::join).route_layer(gate(Gate::Join)))
        .route("/v1/campaigns/:id/battle/ticket", post(routes::ticket).route_layer(gate(Gate::Seat)))
        .route("/v1/campaigns/:id/host/leave", post(routes::host_leave).route_layer(gate(Gate::Seat)))
        .route("/v1/campaigns/:id/saves", post(routes::saves).route_layer(gate(Gate::Seat)))
        .route("/v1/content/galaxies", get(content::galaxies))
        .route("/v1/content/galaxies/:id", get(content::galaxy))
        .route("/v1/content/factions", get(content::factions))
        .route("/v1/content/factions/:id", get(content::faction))
        .route("/v1/auth/host/status", get(host_auth::status))
        .route("/v1/auth/host/register/start", post(host_auth::register_start).route_layer(gate(Gate::Auth)))
        .route("/v1/auth/host/register/finish", post(host_auth::register_finish).route_layer(gate(Gate::Auth)))
        .route("/v1/auth/host/login/start", post(host_auth::login_start).route_layer(gate(Gate::Auth)))
        .route("/v1/auth/host/login/finish", post(host_auth::login_finish).route_layer(gate(Gate::Auth)))
        .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, REQUEST_WITHIN))
        .route("/v1/campaigns/:id/ws", get(ws::upgrade).route_layer(gate(Gate::Socket)))
        .fallback(|| async { ApiError::new(StatusCode::NOT_FOUND, "not_found", "No such route") })
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(axum::middleware::from_fn(refuse_foreign_origin))
        .layer(cors())
        .with_state(app)
}

/// Lets a guarded request through only when its secrets may travel (TLS or loopback) and its address
/// has room under the gate's limit. Runs before the body is read, so a refused client sends no body.
async fn guard(
    State((app, gate)): State<(Arc<App>, Gate)>,
    Extension(peer): Extension<Peer>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    if !peer.may_send_secrets() {
        return Err(ApiError::tls_required());
    }
    app.limits.of(gate).check(&peer)?;
    Ok(next.run(request).await)
}

/// Origins of the desktop app's webview (Windows and other platforms) and of the Vite dev server.
const APP_ORIGINS: [&str; 5] = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420", "http://127.0.0.1:1420"];

/// Lets only the desktop app's own webview (another origin) read responses, so a web page open on the host's
/// PC cannot drive a local campaign.
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(APP_ORIGINS.map(|origin| header::HeaderValue::from_static(origin)))
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([header::CONTENT_TYPE, HeaderName::from_static(BOOTSTRAP_HEADER)])
}

/// Refuses a browser request whose `Origin` is not the app's own: a simple request (no preflight) from another web
/// page would otherwise still reach the route. Requests without an `Origin` (the app's shell, servers, tools) pass.
async fn refuse_foreign_origin(request: Request, next: Next) -> Result<Response, ApiError> {
    let foreign = request.headers().get(header::ORIGIN).is_some_and(|origin| !APP_ORIGINS.iter().any(|allowed| origin.as_bytes() == allowed.as_bytes()));
    if foreign {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "forbidden_origin", "Requests from this origin are not allowed"));
    }
    Ok(next.run(request).await)
}

/// Parses a JSON body, mapping any failure to 400.
fn parse<T: serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|_err| ApiError::bad_body())
}
