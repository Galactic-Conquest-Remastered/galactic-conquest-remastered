//! Content routes: the galaxies and factions a host can pick in the lobby.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use gc_content::{Galaxy, RequiredMod, Source};
use gc_domain::Catalog;
use gc_protocol::{ContentProblem, FactionList, FactionSummary, GalaxyList, GalaxySummary};

use super::{ApiError, App};

/// `GET /v1/content/galaxies`.
pub async fn galaxies(State(app): State<Arc<App>>) -> Json<GalaxyList> {
    let galaxies = app
        .content
        .galaxies()
        .map(|entry| GalaxySummary {
            id: entry.value.id().clone(),
            name: entry.value.name().to_owned(),
            planet_count: u32::try_from(entry.value.planets().len()).unwrap_or(u32::MAX),
            supports_capitals: entry.value.supports_capitals(),
            builtin: entry.source == Source::Builtin,
        })
        .collect();
    Json(GalaxyList { galaxies, errors: problems(&app, ".galaxy.json") })
}

/// `GET /v1/content/galaxies/{id}`.
pub async fn galaxy(State(app): State<Arc<App>>, Path(id): Path<String>) -> Result<Json<Galaxy>, ApiError> {
    let galaxy = app.content.galaxy(&id).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "unknown_galaxy", "Galaxy not found"))?;
    Ok(Json(galaxy.clone()))
}

/// `GET /v1/content/factions`.
pub async fn factions(State(app): State<Arc<App>>) -> Json<FactionList> {
    let factions = app
        .content
        .factions()
        .map(|entry| FactionSummary { id: entry.value.id.clone(), name: entry.value.name.clone(), builtin: entry.source == Source::Builtin })
        .collect();
    Json(FactionList { factions, errors: problems(&app, ".faction.json") })
}

/// `GET /v1/content/factions/{id}`: the definition and its shop at default balance with every content mod running.
pub async fn faction(State(app): State<Arc<App>>, Path(id): Path<String>) -> Result<Json<serde_json::Value>, ApiError> {
    let faction = app.content.faction(&id).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "unknown_faction", "Faction not found"))?;
    let catalog = Catalog::build(faction, app.content.shop_rules(), app.content.balance(), faction.id.as_str(), &RequiredMod::ALL);
    Ok(Json(serde_json::json!({ "faction": faction, "shopCatalog": catalog })))
}

/// Skipped host files whose name ends with `suffix`.
fn problems(app: &App, suffix: &str) -> Vec<ContentProblem> {
    app.content
        .skipped()
        .iter()
        .filter(|skipped| skipped.file.ends_with(suffix))
        .map(|skipped| ContentProblem { file: skipped.file.clone(), messages: skipped.issues.iter().map(|issue| issue.message().to_owned()).collect() })
        .collect()
}
