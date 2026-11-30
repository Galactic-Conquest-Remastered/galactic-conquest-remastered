// Nexus Mods account: the app's Nexus website session (sign-in), and the HTTP client that names this app to the Nexus API.
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Url, Webview};

use super::{nexus_browser, nexus_download, nexus_session};
use crate::host_secrets;

// Nexus game domain and numeric id for Star Wars Battlefront II (2017).
pub const GAME_DOMAIN: &str = "starwarsbattlefront22017";
pub const GAME_ID: u32 = 2229;
const SIGN_IN_URL: &str = "https://users.nexusmods.com/auth/sign_in";
// Names this app to the Nexus API (Application-Name and Application-Version, as the API rules ask).
const APP_NAME: &str = "Galactic Conquest Remastered";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
// Browser-like UA for file downloads from the links Nexus gives the window.
pub const BROWSER_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(600);

// Shared Nexus API client that names this app on every request; installs the ring TLS provider the app already uses.
pub fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .user_agent(format!("{}/{APP_VERSION}", APP_NAME.replace(' ', "-")))
            .default_headers(app_headers())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default()
    })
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

// Application-Name and Application-Version headers for every Nexus API request.
fn app_headers() -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("Application-Name", reqwest::header::HeaderValue::from_static(APP_NAME));
    headers.insert("Application-Version", reqwest::header::HeaderValue::from_static(APP_VERSION));
    headers
}

/// Deletes the Nexus API key an earlier version let players paste; the app no longer uses one.
pub fn forget_old_api_key(app: &AppHandle) {
    if let Err(error) = host_secrets::delete_host_secret(app, host_secrets::NEXUS_KEY_NAME.to_string()) {
        crate::app_log::error("nexus", &format!("could not delete the old Nexus API key: {error}"));
    }
}

// True while the app's Nexus website session was last seen signed in.
#[tauri::command]
pub fn nexus_status(app: AppHandle) -> bool {
    nexus_session::is_signed_in(&app)
}

// Forgets the webview session.
#[tauri::command]
pub async fn nexus_sign_out(app: AppHandle) -> Result<(), String> {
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
/// Battlefront II mods page in it, or closes the window with `close_after`. The sign-in page shows while the first
/// session check runs (it takes about 10 s behind Cloudflare). A session already signed in closes a window this call
/// opened just to check, and sends an open one back to the mods page.
#[tauri::command]
pub async fn nexus_sign_in(app: AppHandle, close_after: Option<bool>) -> Result<(), String> {
    let was_open = nexus_browser::is_open(&app);
    let sign_in = Url::parse(SIGN_IN_URL).map_err(|error| error.to_string())?;
    let page = nexus_browser::open(&app, Some(sign_in))?;
    if nexus_session::refresh(&app, &page).await {
        if was_open {
            page.navigate(nexus_browser::home_url()).map_err(|error| error.to_string())?;
        } else {
            nexus_browser::close(&app);
        }
    } else {
        wait_for_sign_in(&app, &page).await?;
        if close_after == Some(true) {
            nexus_browser::close(&app);
        } else {
            page.navigate(nexus_browser::home_url()).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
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

    // Every Nexus API request names this app and its version.
    #[test]
    fn api_requests_name_the_app() {
        let headers = app_headers();
        assert_eq!(headers["Application-Name"], "Galactic Conquest Remastered");
        assert_eq!(headers["Application-Version"], env!("CARGO_PKG_VERSION"));
    }
}