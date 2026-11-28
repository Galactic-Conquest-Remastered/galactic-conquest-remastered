// Nexus Mods account: the app's Nexus website session (sign-in), plus an optional pasted API key kept in DPAPI storage.
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Url, Webview};

use super::{nexus_browser, nexus_download, nexus_session};
use crate::host_secrets;

// Nexus game domain and numeric id for Star Wars Battlefront II (2017).
pub const GAME_DOMAIN: &str = "starwarsbattlefront22017";
pub const GAME_ID: u32 = 2229;
// DPAPI storage key for the API key.
const SECRET_KEY: &str = host_secrets::NEXUS_KEY_NAME;
const VALIDATE_URL: &str = "https://api.nexusmods.com/v1/users/validate.json";
const SIGN_IN_URL: &str = "https://users.nexusmods.com/auth/sign_in";
// Identifies this app to the Nexus API.
const API_USER_AGENT: &str = "BattlefrontGC/0.1 (Tauri)";
// Browser-like UA for site (non-API) requests.
pub const BROWSER_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(600);

// Account state returned to the UI; matches types.ts NexusAccount.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusAccount {
    /// Nexus user name; known only with an API key.
    pub name: Option<String>,
    pub is_premium: bool,
}

// Last validated account, so downloads can check Premium without another round trip.
static ACCOUNT: Mutex<Option<NexusAccount>> = Mutex::new(None);

// Shared HTTP client; installs the ring TLS provider the app already uses.
pub fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .user_agent(API_USER_AGENT)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default()
    })
}

// Loads the stored API key, if any.
pub fn stored_key(app: &AppHandle) -> Result<Option<String>, String> {
    host_secrets::load_host_secret(app, SECRET_KEY.to_string())
}

// Directory holding the persistent Nexus webview session (cookies).
pub fn webview_data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .resolve("nexus-webview", tauri::path::BaseDirectory::AppLocalData)
        .map_err(|error| format!("Could not resolve Nexus webview directory: {error}"))?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
    Ok(dir)
}

// Cached account from the last validation.
pub fn cached_account() -> Option<NexusAccount> {
    ACCOUNT.lock().ok().and_then(|guard| guard.clone())
}

// Replaces the cached account.
fn set_cached(account: Option<NexusAccount>) {
    if let Ok(mut guard) = ACCOUNT.lock() {
        *guard = account;
    }
}

// Reads name and premium flag from a validate.json body.
pub fn parse_validate(body: &Value) -> Option<NexusAccount> {
    let name = Some(body.get("name")?.as_str()?.to_string());
    let is_premium = body.get("is_premium").and_then(Value::as_bool).unwrap_or(false);
    Some(NexusAccount { name, is_premium })
}

// Validates a key against the Nexus API. Err("INVALID_KEY") for 401/403.
pub async fn validate_key(key: &str) -> Result<NexusAccount, String> {
    let response = http()
        .get(VALIDATE_URL)
        .header("apikey", key)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| format!("Could not reach Nexus Mods: {}", error.without_url()))?;
    let status = response.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("INVALID_KEY".to_string());
    }
    if !status.is_success() {
        return Err(format!("Nexus Mods returned HTTP {status} while validating the key."));
    }
    let body: Value = response.json().await.map_err(|_| "Nexus Mods sent an unreadable validation reply.".to_string())?;
    parse_validate(&body).ok_or_else(|| "Nexus Mods validation reply had no user name.".to_string())
}

// Validates, stores, and caches a key.
async fn accept_key(app: &AppHandle, key: &str) -> Result<NexusAccount, String> {
    let account = validate_key(key).await.map_err(|error| {
        if error == "INVALID_KEY" { "That Nexus API key was rejected.".to_string() } else { error }
    })?;
    host_secrets::store_host_secret(app, SECRET_KEY.to_string(), key.to_string())?;
    set_cached(Some(account.clone()));
    Ok(account)
}

// Returns the signed-in account, or None when signed out.
#[tauri::command]
pub async fn nexus_status(app: AppHandle) -> Result<Option<NexusAccount>, String> {
    current_account(&app).await
}

// The API key's account when a valid key is stored, else the website session's (no name, treated as free), else None.
async fn current_account(app: &AppHandle) -> Result<Option<NexusAccount>, String> {
    if let Some(key) = stored_key(app)? {
        match validate_key(&key).await {
            Ok(account) => {
                set_cached(Some(account.clone()));
                return Ok(Some(account));
            }
            Err(error) if error == "INVALID_KEY" => host_secrets::delete_host_secret(app, SECRET_KEY.to_string())?,
            Err(error) => return Err(error),
        }
    }
    set_cached(None);
    Ok(nexus_session::is_signed_in(app).then_some(NexusAccount { name: None, is_premium: false }))
}

// Saves a pasted personal API key after validating it.
#[tauri::command]
pub async fn nexus_set_api_key(app: AppHandle, key: String) -> Result<NexusAccount, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Paste your Nexus API key first.".to_string());
    }
    accept_key(&app, key).await
}

// Forgets the key and the webview session.
#[tauri::command]
pub async fn nexus_sign_out(app: AppHandle) -> Result<(), String> {
    host_secrets::delete_host_secret(&app, SECRET_KEY.to_string())?;
    set_cached(None);
    nexus_session::set_signed_in(&app, false);
    if let Some(window) = app.get_window(nexus_browser::WINDOW_LABEL) {
        let _ = window.destroy();
    }
    if let Some(window) = app.get_webview_window(nexus_download::FETCH_LABEL) {
        let _ = window.destroy();
    }
    // Best effort: WebView2 may still hold files for a moment.
    if let Ok(dir) = webview_data_dir(&app) {
        let _ = std::fs::remove_dir_all(dir);
    }
    Ok(())
}

/// Opens the Nexus window on the sign-in page, waits until the app's Nexus session is signed in, then shows the
/// Battlefront II mods page in it, or closes the window with `close_after`. A session already signed in closes a
/// window this call opened just to check.
#[tauri::command]
pub async fn nexus_sign_in(app: AppHandle, close_after: Option<bool>) -> Result<NexusAccount, String> {
    let was_open = nexus_browser::is_open(&app);
    let page = nexus_browser::open(&app, None)?;
    if nexus_session::refresh(&app, &page).await {
        if !was_open {
            nexus_browser::close(&app);
        }
    } else {
        page.navigate(Url::parse(SIGN_IN_URL).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
        wait_for_sign_in(&app, &page).await?;
        if close_after == Some(true) {
            nexus_browser::close(&app);
        } else {
            page.navigate(nexus_browser::home_url()).map_err(|error| error.to_string())?;
        }
    }
    current_account(&app).await?.ok_or_else(|| "Nexus Mods did not return an account.".to_string())
}

// Polls the Nexus window's session until it signs in, the window closes, or the time runs out.
async fn wait_for_sign_in(app: &AppHandle, page: &Webview) -> Result<(), String> {
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if !nexus_browser::is_open(app) {
            return Err("The Nexus window was closed before you signed in.".to_string());
        }
        if nexus_session::refresh(app, page).await {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("Nexus sign-in timed out.".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validate_body_maps_name_and_premium() {
        let body = json!({ "user_id": 1, "name": "SampleUser", "is_premium": true, "is_supporter": true });
        assert_eq!(parse_validate(&body), Some(NexusAccount { name: Some("SampleUser".into()), is_premium: true }));
        assert_eq!(parse_validate(&json!({ "name": "A" })).unwrap().is_premium, false);
        assert_eq!(parse_validate(&json!({})), None);
    }
}
