//! Campaign routes: health, the campaign list, info, joining, battle tickets, and the host leaving.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use gc_protocol::{BattleTicket, CampaignList, ClientVersion, Info, JoinRequest, JoinResponse, SaveList, SavesRequest, SeatProof};

use super::{ApiError, App, parse};
use crate::ids::secrets_match;
use crate::version::Mismatch;

/// `GET /v1/health`: liveness plus when the running binary was built, for the desktop app's staleness check.
pub async fn health(State(app): State<Arc<App>>) -> impl IntoResponse {
    Json(serde_json::json!({ "ok": true, "builtAt": app.built_at }))
}

/// `GET /v1/campaigns`: public facts for every campaign.
pub async fn campaigns(State(app): State<Arc<App>>) -> Json<CampaignList> {
    let mut campaigns = Vec::new();
    for handle in app.campaigns.values() {
        campaigns.extend(handle.info().await);
    }
    Json(CampaignList { campaigns })
}

/// `GET /v1/campaigns/{id}/info`.
pub async fn info(State(app): State<Arc<App>>, Path(id): Path<String>) -> Result<Json<Info>, ApiError> {
    let info = app.campaign(&id)?.info().await.ok_or_else(|| ApiError::from(crate::inbox::Denied::Unavailable))?;
    Ok(Json(info))
}

/// `POST /v1/campaigns/{id}/join`: checks the join password and the app's version, then issues and seats a new player.
pub async fn join(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(client): Query<ClientVersion>,
    body: Bytes,
) -> Result<Json<JoinResponse>, ApiError> {
    let campaign = app.campaign(&id)?;
    let request: JoinRequest = parse(&body)?;
    if let Some(expected) = &app.join_password {
        let given = request.password.as_deref().unwrap_or_default();
        if !secrets_match(given, expected.expose()) {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "join_denied", "Invalid join password"));
        }
    }
    // After the password, so a stranger cannot write into a protected campaign's chat.
    if let Some(mismatch) = Mismatch::of(&client) {
        campaign.refused_join(request.name, mismatch, client).await;
        let (code, message) = mismatch.error();
        return Err(ApiError::new(StatusCode::CONFLICT, code, message));
    }
    Ok(Json(campaign.join(request.name).await?))
}

/// `POST /v1/campaigns/{id}/battle/ticket`: the running battle's server id and password for a participant.
pub async fn ticket(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<BattleTicket>, ApiError> {
    let proof: SeatProof = parse(&body)?;
    Ok(Json(app.campaign(&id)?.ticket(proof.player_id, proof.credentials).await?))
}

/// `POST /v1/campaigns/{id}/saves`: the host reads or changes the campaign's saves.
pub async fn saves(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<SaveList>, ApiError> {
    let request: SavesRequest = parse(&body)?;
    Ok(Json(app.campaign(&id)?.saves(request.player_id, request.credentials, request.action).await?))
}

/// `POST /v1/campaigns/{id}/host/leave`: the local host ends the campaign and the server stops.
pub async fn host_leave(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let proof: SeatProof = parse(&body)?;
    app.campaign(&id)?.host_leave(proof.player_id, proof.credentials).await?;
    Ok(StatusCode::NO_CONTENT)
}
