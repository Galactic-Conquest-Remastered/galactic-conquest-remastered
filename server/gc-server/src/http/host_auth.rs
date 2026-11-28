//! Host login routes: OPAQUE registration behind the bootstrap token, and login that binds the host seat.

use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::Json;
use axum::extract::{Extension, State};
use axum::http::{HeaderMap, StatusCode};
use gc_protocol::{HostSession, HostStatus, LoginFinish, LoginFinished, LoginStart, LoginStarted, RegisterFinish, RegisterStart, RegisterStarted};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::{ApiError, App, parse};
use crate::auth::{AuthError, BOOTSTRAP_HEADER};
use crate::inbox::Denied;

/// `GET /v1/auth/host/status`.
pub async fn status(State(app): State<Arc<App>>) -> Json<HostStatus> {
    Json(HostStatus { registered: app.auth().registered() })
}

/// `POST /v1/auth/host/register/start`.
pub async fn register_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<RegisterStarted>, ApiError> {
    let request: RegisterStart = parse(&body)?;
    let response = app.auth().register_start(bootstrap(&headers), &request.user_identifier, &request.registration_request)?;
    Ok(Json(RegisterStarted { registration_response: response }))
}

/// `POST /v1/auth/host/register/finish`.
pub async fn register_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let request: RegisterFinish = parse(&body)?;
    let created_at = OffsetDateTime::now_utc().format(&Rfc3339).unwrap_or_default();
    app.auth().register_finish(bootstrap(&headers), &request.registration_record, created_at)?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /v1/auth/host/login/start`.
pub async fn login_start(
    State(app): State<Arc<App>>,
    Extension(peer): Extension<super::Peer>,
    body: Bytes,
) -> Result<Json<LoginStarted>, ApiError> {
    let request: LoginStart = parse(&body)?;
    let from = crate::address::Key::of(peer.addr.ip()).to_string();
    let (login_id, login_response) =
        app.auth().login_start_from(&request.user_identifier, &request.start_login_request, &from, Instant::now())?;
    Ok(Json(LoginStarted { login_id, login_response }))
}

/// `POST /v1/auth/host/login/finish`: proves the password, then the seat, then makes that seat the host.
pub async fn login_finish(
    State(app): State<Arc<App>>,
    body: Bytes,
) -> Result<Json<LoginFinished>, ApiError> {
    let request: LoginFinish = parse(&body)?;
    let proven = app.auth().login_finish(&request.login_id, &request.finish_login_request, Instant::now())?;
    let bound = match app.campaigns.get(&request.match_id) {
        Some(handle) => handle.bind_host(request.player_id, request.credentials).await,
        None => Err(Denied::Unauthorized),
    };
    let seat_ok = bound.is_ok();
    app.auth().settle(&proven.holder, seat_ok, Instant::now());
    if !seat_ok {
        return Err(AuthError::InvalidLogin.into());
    }
    Ok(Json(LoginFinished {
        session: HostSession { session_key: proven.session_key, match_id: request.match_id, player_id: request.player_id },
    }))
}

/// The bootstrap token header, when sent.
fn bootstrap(headers: &HeaderMap) -> Option<&str> {
    headers.get(BOOTSTRAP_HEADER).and_then(|value| value.to_str().ok())
}
