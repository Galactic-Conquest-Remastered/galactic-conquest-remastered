// Nexus website session held by the app's Nexus webviews: sign-in check, saved state, and change event.
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Url, Webview};

use super::nexus_download;

/// Event sent to the UI whenever the saved sign-in state flips.
pub const ACCOUNT_EVENT: &str = "nexus-account-changed";
/// Event sent to the UI when a sign-in check with Nexus starts (`true`) or ends (`false`).
pub const CHECK_EVENT: &str = "nexus-session-checking";
// Prefix of Nexus's session cookies (`nexusmods_session`, `nexusmods_session_refresh`); they change when the player signs in or out.
const SESSION_COOKIE_PREFIX: &str = "nexusmods_session";
const SITE_URL: &str = "https://www.nexusmods.com/";
// Any public Battlefront II file works (IOI V7.02 here): Nexus hands its download link only to a signed-in session.
const PROBE_FILE_ID: u64 = 34662;
// Marker file present while the app's Nexus session is signed in.
const STATE_FILE: &str = "nexus-session.json";

// Last session cookie value checked against Nexus, and whether it was signed in.
static PROBED: Mutex<Option<(Option<String>, bool)>> = Mutex::new(None);
// One sign-in check at a time, so page loads and the sign-in wait do not probe the same cookies twice.
static PROBE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
// True while a sign-in check is asking Nexus, so a toolbar that loads mid-check can show it.
static CHECKING: AtomicBool = AtomicBool::new(false);

// Path of the signed-in marker.
fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map(|dir| dir.join(STATE_FILE)).map_err(|error| error.to_string())
}

/// True while the app's Nexus web session was last seen signed in.
pub fn is_signed_in(app: &AppHandle) -> bool {
    state_path(app).is_ok_and(|path| path.is_file())
}

/// Saves the sign-in state and tells the UI when it changed.
pub fn set_signed_in(app: &AppHandle, signed_in: bool) {
    let Ok(path) = state_path(app) else { return };
    if path.is_file() == signed_in {
        return;
    }
    let saved = if signed_in {
        path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&path, b"{}"))
    } else {
        forget_probe();
        std::fs::remove_file(&path)
    };
    if saved.is_ok() {
        let _ = app.emit(ACCOUNT_EVENT, ());
    }
}

// Drops the cached probe result so the next check asks Nexus again.
fn forget_probe() {
    if let Ok(mut probed) = PROBED.lock() {
        *probed = None;
    }
}

// Nexus's own session cookies (`nexusmods_session*`) in this webview's profile, as one comparable string.
// Blocks on the UI thread, so never call it from there.
fn session_cookies(window: &Webview) -> Option<String> {
    let site = Url::parse(SITE_URL).ok()?;
    let mut pairs: Vec<String> = window
        .cookies_for_url(site)
        .ok()?
        .iter()
        .filter(|cookie| cookie.name().starts_with(SESSION_COOKIE_PREFIX))
        .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
        .collect();
    pairs.sort();
    (!pairs.is_empty()).then(|| pairs.join("; "))
}

/// Checks whether the webview's Nexus session is signed in and saves the answer.
/// Session cookies Nexus has not been asked about yet are checked with one download-link request from a hidden Nexus
/// page; a plain HTTP request gets Cloudflare's challenge instead. With no answer the saved state stays.
pub async fn refresh(app: &AppHandle, window: &Webview) -> bool {
    let _probe_guard = PROBE_LOCK.lock().await;
    let cookie = session_cookies(window);
    let cached = PROBED.lock().ok().and_then(|probed| probed.clone());
    let signed_in = match cached {
        Some((value, signed_in)) if value == cookie => signed_in,
        _ => match ask_nexus(app).await {
            Some(signed_in) => {
                if let Ok(mut probed) = PROBED.lock() {
                    *probed = Some((cookie, signed_in));
                }
                signed_in
            }
            None => return is_signed_in(app),
        },
    };
    set_signed_in(app, signed_in);
    signed_in
}

// Asks Nexus whether the session is signed in (about 10 s behind Cloudflare) and tells the UI while it does.
async fn ask_nexus(app: &AppHandle) -> Option<bool> {
    set_checking(app, true);
    let answer = nexus_download::page_gives_link(app, PROBE_FILE_ID).await;
    set_checking(app, false);
    answer
}

// Saves whether a check is running and sends it to the UI.
fn set_checking(app: &AppHandle, checking: bool) {
    CHECKING.store(checking, Ordering::SeqCst);
    let _ = app.emit(CHECK_EVENT, checking);
}

/// True while a sign-in check is asking Nexus.
#[tauri::command]
pub fn nexus_session_checking() -> bool {
    CHECKING.load(Ordering::SeqCst)
}
