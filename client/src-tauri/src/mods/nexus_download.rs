// Nexus file download: link resolution (Premium API or free-account session), streaming, extraction, rescan.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewWindow};
use tokio::io::AsyncWriteExt;

use super::library::{self, LibraryMod};
use super::nexus_api;
use super::nexus_auth::{self, BROWSER_USER_AGENT, GAME_DOMAIN, GAME_ID};
use super::nexus_hosts;
use super::{nexus_browser, nexus_session};

// Label of the hidden webview that holds the signed-in Nexus session.
pub const FETCH_LABEL: &str = "nexus-fetch";
const PROGRESS_EVENT: &str = "nexus-download-progress";
const GENERATE_URL: &str = "https://www.nexusmods.com/Core/Libs/Common/Managers/Downloads?GenerateDownloadUrl";
// URL fragment prefix the hidden page uses to hand the response back to Rust.
const HASH_PREFIX: &str = "gcnexus=";
const LINK_TIMEOUT: Duration = Duration::from_secs(25);
// Largest download, single extracted file, and total extraction accepted (Battlefront+ alone is 4.4 GB).
const MAX_DOWNLOAD_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = MAX_DOWNLOAD_BYTES;
const MAX_EXTRACT_BYTES: u64 = MAX_DOWNLOAD_BYTES;

// (modId, fileId) pairs currently downloading.
static ACTIVE: Mutex<Vec<(u64, u64)>> = Mutex::new(Vec::new());

// Holds the per-file download lock until dropped.
struct DownloadLock((u64, u64));

impl DownloadLock {
    // Takes the lock or reports that the file is already downloading.
    fn acquire(mod_id: u64, file_id: u64) -> Result<Self, String> {
        let mut active = ACTIVE.lock().map_err(|_| "Download state is unavailable.".to_string())?;
        if active.contains(&(mod_id, file_id)) {
            return Err("This file is already downloading.".to_string());
        }
        active.push((mod_id, file_id));
        Ok(Self((mod_id, file_id)))
    }
}

impl Drop for DownloadLock {
    // Releases the lock.
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.retain(|key| *key != self.0);
        }
    }
}

// Progress payload; matches types.ts NexusDownloadProgress.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    mod_id: u64,
    file_id: u64,
    received_bytes: u64,
    total_bytes: u64,
    phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed: Option<Vec<LibraryMod>>,
}

// Sends one progress event to the UI.
fn emit(app: &AppHandle, base: &Progress, phase: &'static str, received: u64, total: u64) {
    let event = Progress { phase, received_bytes: received, total_bytes: total, error: None, installed: None, ..base.clone() };
    let _ = app.emit(PROGRESS_EVENT, event);
}

// Downloads a Nexus file into the mods folder and returns the mods it installed.
#[tauri::command]
pub async fn nexus_download(app: AppHandle, mod_id: u64, file_id: u64, version: Option<String>) -> Result<Vec<LibraryMod>, String> {
    start_download(app, mod_id, file_id, version, LinkSource::Resolve(None)).await
}

// Installs the file from an nxm link, authorized by the key Nexus put in that link.
pub async fn nexus_download_nxm(app: AppHandle, link: super::nexus_hosts::NxmLink) -> Result<Vec<LibraryMod>, String> {
    start_download(app, link.mod_id, link.file_id, None, LinkSource::Resolve(link.auth)).await
}

/// Installs a file from a download link Nexus already gave the Nexus window.
pub async fn nexus_download_direct(app: AppHandle, mod_id: u64, file_id: u64, url: String) -> Result<Vec<LibraryMod>, String> {
    start_download(app, mod_id, file_id, None, LinkSource::Direct(url)).await
}

/// Reports a download that failed before it could start.
pub fn report_failure(app: &AppHandle, mod_id: u64, file_id: u64, error: &str) {
    let base = Progress { mod_id, file_id, received_bytes: 0, total_bytes: 0, phase: "failed", error: Some(error.to_string()), installed: None };
    let _ = app.emit(PROGRESS_EVENT, base);
}

// Where the file's download link comes from.
enum LinkSource {
    // Ask Nexus: API key (with the nxm link's key, if any) or the app's Nexus session.
    Resolve(Option<super::nexus_hosts::NxmAuth>),
    // A link Nexus already handed out.
    Direct(String),
}

// Shared flow: holds the file's download lock, emits progress events, and returns the installed mods or the failure.
async fn start_download(
    app: AppHandle,
    mod_id: u64,
    file_id: u64,
    version: Option<String>,
    source: LinkSource,
) -> Result<Vec<LibraryMod>, String> {
    // A file already downloading reports through that download; a failure event here would wipe its progress.
    let lock = DownloadLock::acquire(mod_id, file_id);
    nexus_browser::download_started(&app, mod_id, file_id);
    let _lock = lock?;
    let base = Progress { mod_id, file_id, received_bytes: 0, total_bytes: 0, phase: "resolving", error: None, installed: None };
    emit(&app, &base, "resolving", 0, 0);
    match run_download(&app, &base, version.as_deref(), source).await {
        Ok(installed) => {
            let _ = app.emit(PROGRESS_EVENT, Progress { phase: "done", installed: Some(installed.clone()), ..base.clone() });
            Ok(installed)
        }
        Err(error) => {
            let _ = app.emit(PROGRESS_EVENT, Progress { phase: "failed", error: Some(error.clone()), ..base.clone() });
            Err(error)
        }
    }
}

// Full pipeline: verify the file belongs to this Battlefront II mod, stream, install, rescan.
async fn run_download(
    app: &AppHandle,
    base: &Progress,
    version: Option<&str>,
    source: LinkSource,
) -> Result<Vec<LibraryMod>, String> {
    let verified = nexus_api::verify_download(app, base.mod_id, base.file_id, version).await?;
    let mods_dir = library::resolve_mods_dir()?;
    if let Some(files) = recorded_install(&mods_dir, base.mod_id, base.file_id) {
        emit(app, base, "extracting", 0, 0);
        return tokio::task::spawn_blocking(move || installed_infos(&mods_dir, &files))
            .await
            .map_err(|error| error.to_string());
    }
    let url = match source {
        LinkSource::Direct(url) => url,
        LinkSource::Resolve(auth) => resolve_link(app, base, auth.as_ref()).await?,
    };
    check_download_url(&url)?;
    let dir = mods_dir;
    let temp = dir.join(format!(".nexus-{}-{}-{}.part", base.mod_id, base.file_id, uuid::Uuid::new_v4()));
    let file_name = file_name_from_url(&url);
    let result = stream_to_file(app, base, &url, &temp, verified.size_bytes).await;
    let installed = match result {
        Ok(()) => {
            emit(app, base, "extracting", 0, 0);
            let (temp, dir, name) = (temp.clone(), dir.clone(), file_name);
            tokio::task::spawn_blocking(move || {
                // One disk install at a time; the network transfers above still run in parallel.
                let _install = INSTALL_LOCK.lock().unwrap_or_else(|error| error.into_inner());
                install_download(&temp, &dir, &name, &mut |_, _| {})
            })
            .await
            .map_err(|error| error.to_string())?
        }
        Err(error) => Err(error),
    };
    let _ = fs::remove_file(&temp);
    let installed_paths = installed?;
    record_install(&dir, base.mod_id, base.file_id, &installed_paths);
    let scan_dir = dir.clone();
    tokio::task::spawn_blocking(move || installed_infos(&scan_dir, &installed_paths))
        .await
        .map_err(|error| error.to_string())
}

// Asks Nexus for the file's link: API key when one is stored (Premium, or with an nxm key), else the app's Nexus session.
async fn resolve_link(app: &AppHandle, base: &Progress, auth: Option<&super::nexus_hosts::NxmAuth>) -> Result<String, String> {
    let key = nexus_auth::stored_key(app)?;
    let account = match (nexus_auth::cached_account(), key.as_deref()) {
        (Some(account), _) => Some(account),
        (None, Some(key)) => nexus_auth::validate_key(key).await.ok(),
        _ => None,
    };
    let premium = account.as_ref().is_some_and(|account| account.is_premium);
    match (premium, key.as_deref(), auth) {
        (true, Some(key), _) => premium_link(key, base.mod_id, base.file_id, None).await,
        (_, Some(key), Some(auth)) => premium_link(key, base.mod_id, base.file_id, Some(auth)).await,
        _ => {
            let link = free_link(app, base.file_id).await;
            if link.as_ref().is_err_and(|error| error == LOGIN_REQUIRED) {
                nexus_session::set_signed_in(app, false);
            }
            link
        }
    }
}

// Name of the index that remembers which Nexus files are already in the mods folder.
const INDEX_FILE: &str = ".gc-nexus-index.json";
// Serializes index reads and writes across concurrent downloads.
static INDEX_LOCK: Mutex<()> = Mutex::new(());
// Serializes extraction into the mods folder across concurrent downloads.
static INSTALL_LOCK: Mutex<()> = Mutex::new(());

// Reads the index; empty when missing or unreadable.
fn read_index(dir: &Path) -> std::collections::HashMap<String, Vec<String>> {
    fs::read(dir.join(INDEX_FILE)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

// Index key for one Nexus file.
fn index_key(mod_id: u64, file_id: u64) -> String {
    format!("{mod_id}:{file_id}")
}

/// Nexus (mod id, file id) per installed file name, from the mods folder's download index.
pub(super) fn nexus_ids_by_file(dir: &Path) -> std::collections::HashMap<String, (u32, u32)> {
    let mut ids = std::collections::HashMap::new();
    for (key, names) in read_index(dir) {
        let Some((mod_id, file_id)) = key.split_once(':') else { continue };
        let (Ok(mod_id), Ok(file_id)) = (mod_id.parse::<u32>(), file_id.parse::<u32>()) else { continue };
        for name in names {
            ids.insert(name, (mod_id, file_id));
        }
    }
    ids
}

/// Reads a download index file; empty when missing or unreadable.
pub(super) fn read_index_file(path: &Path) -> std::collections::HashMap<String, Vec<String>> {
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// File name of the download index inside a mods folder.
pub(super) const DOWNLOAD_INDEX: &str = INDEX_FILE;

// Files from an earlier install of this Nexus file, only when every one is still on disk.
fn recorded_install(dir: &Path, mod_id: u64, file_id: u64) -> Option<Vec<PathBuf>> {
    let _guard = INDEX_LOCK.lock().ok()?;
    let names = read_index(dir).remove(&index_key(mod_id, file_id))?;
    let paths: Vec<PathBuf> = names.iter().map(|name| dir.join(name)).collect();
    (!paths.is_empty() && paths.iter().all(|path| path.is_file())).then_some(paths)
}

// Remembers the files a download installed, so the next request can skip the download. An index that no longer parses
// is kept aside as `.corrupt` instead of being replaced by one entry, and the new index replaces the old in one rename.
pub(super) fn record_install(dir: &Path, mod_id: u64, file_id: u64, paths: &[PathBuf]) {
    let Ok(_guard) = INDEX_LOCK.lock() else { return };
    let names: Vec<String> = paths.iter().filter_map(|path| path.file_name()).map(|name| name.to_string_lossy().into_owned()).collect();
    let path = dir.join(INDEX_FILE);
    let unreadable = fs::read(&path).is_ok_and(|bytes| serde_json::from_slice::<std::collections::HashMap<String, Vec<String>>>(&bytes).is_err());
    if unreadable {
        let _ = fs::rename(&path, dir.join(format!("{INDEX_FILE}.corrupt")));
    }
    let mut index = read_index(dir);
    index.insert(index_key(mod_id, file_id), names);
    if let Ok(bytes) = serde_json::to_vec_pretty(&index) {
        let _ = write_replacing(&path, &bytes);
    }
}

// Deletes `.nexus-*.part` files a crash or a killed app left in the mods folder (no download runs at startup);
// Deletes partial downloads (`.nexus-*.part`) and unfinished install folders (`.installing-*`) a crash left in
// `dir`; returns how many went.
pub fn remove_partial_downloads(dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    entries
        .filter_map(Result::ok)
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if name.starts_with(".nexus-") && name.ends_with(".part") {
                fs::remove_file(&path).is_ok()
            } else if name.starts_with(STAGING_PREFIX) && path.is_dir() {
                fs::remove_dir_all(&path).is_ok()
            } else {
                false
            }
        })
        .count()
}

// Writes a file through a temp file beside it and renames it over the target, so a crash never leaves it half written.
pub(crate) fn write_replacing(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temp = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temp, bytes)?;
    fs::rename(&temp, path).inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

// Library entries for exactly these installed files.
pub(super) fn installed_infos(dir: &Path, paths: &[PathBuf]) -> Vec<LibraryMod> {
    let wanted: Vec<String> = paths.iter().map(|path| path.to_string_lossy().into_owned()).collect();
    library::scan(dir).into_iter().map(|entry| entry.info).filter(|info| wanted.contains(&info.path)).collect()
}

// Fails unless the URL is https on a Nexus download host.
pub fn check_download_url(url: &str) -> Result<(), String> {
    match Url::parse(url) {
        Ok(parsed) if nexus_hosts::is_download_url(&parsed) => Ok(()),
        _ => Err("Nexus Mods returned a download link on an unexpected host; refusing it.".to_string()),
    }
}

// Nexus API download_link.json, first mirror. An nxm link's key/expires authorize non-premium downloads.
async fn premium_link(key: &str, mod_id: u64, file_id: u64, auth: Option<&super::nexus_hosts::NxmAuth>) -> Result<String, String> {
    let url = format!("https://api.nexusmods.com/v1/games/{GAME_DOMAIN}/mods/{mod_id}/files/{file_id}/download_link.json");
    let mut request = nexus_auth::http().get(url).header("apikey", key).timeout(Duration::from_secs(30));
    if let Some(auth) = auth {
        request = request.query(&[("key", auth.key.as_str()), ("expires", auth.expires.as_str())]);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Could not reach Nexus Mods: {}", error.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("Nexus Mods refused the download link (HTTP {}).", response.status()));
    }
    let body: Value = response.json().await.map_err(|_| "Nexus Mods sent an unreadable download reply.".to_string())?;
    parse_premium_link(&body).ok_or_else(|| "Nexus Mods returned no download link.".to_string())
}

// First `URI` of a download_link.json array.
pub fn parse_premium_link(body: &Value) -> Option<String> {
    body.as_array()?.first()?.get("URI")?.as_str().map(str::to_string).filter(|uri| !uri.is_empty())
}

// Reads the `url` from a GenerateDownloadUrl response; None when signed out (`[]`) or not JSON.
pub fn parse_generate_url(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body.trim()).ok()?;
    value.get("url")?.as_str().map(str::to_string).filter(|url| !url.is_empty())
}

// Whether a GenerateDownloadUrl body holds a link; None when it is not JSON (a Cloudflare or error page).
pub fn reply_has_link(body: &str) -> Option<bool> {
    serde_json::from_str::<Value>(body.trim()).ok()?;
    Some(parse_generate_url(body).is_some())
}

// Reads the response the hidden page stored in the URL fragment.
pub fn parse_hash_payload(fragment: &str) -> Option<String> {
    let encoded = fragment.strip_prefix(HASH_PREFIX)?;
    Some(percent_decode_str(encoded).decode_utf8_lossy().into_owned())
}

// Page JS: POSTs GenerateDownloadUrl with session cookies and stores the body in the URL fragment.
fn fetch_script(file_id: u64) -> String {
    format!(
        "(function(){{var run=function(){{fetch('{GENERATE_URL}',{{method:'POST',credentials:'include',\
headers:{{'Content-Type':'application/x-www-form-urlencoded','x-requested-with':'XMLHttpRequest'}},\
body:'fid={file_id}&game_id={GAME_ID}&collection_id=0'}}).then(function(r){{return r.text();}})\
.then(function(t){{location.hash='{HASH_PREFIX}'+encodeURIComponent(t);}}).catch(function(){{location.hash='{HASH_PREFIX}';}});}};\
window.__gcRun=run;if(location.hostname!=='www.nexusmods.com')return;\
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();}})();"
    )
}

// Serializes free downloads: each one replaces the single hidden fetch window, so they cannot overlap.
fn free_link_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

// Free account: needs the signed-in webview session. Tries cookies + reqwest, then the page itself.
async fn free_link(app: &AppHandle, file_id: u64) -> Result<String, String> {
    let _free_guard = free_link_lock().lock().await;
    let game_page = game_page()?;
    let window = open_fetch_page(app, &game_page, file_id)?;
    // No Nexus cookies at all means this app was never signed in; say so now instead of after the page timeout.
    let signed_out = window.cookies_for_url(game_page.clone()).is_ok_and(|cookies| cookies.is_empty());
    let outcome = if signed_out {
        Err(LOGIN_REQUIRED.to_string())
    } else {
        match link_with_cookies(&window, &game_page, file_id).await {
            Some(url) => Ok(url),
            None => link_via_page(&window).await,
        }
    };
    let _ = window.destroy();
    outcome
}

// Battlefront II game page on Nexus, where the hidden fetch page loads.
fn game_page() -> Result<Url, String> {
    Url::parse(&format!("https://www.nexusmods.com/{GAME_DOMAIN}")).map_err(|error| error.to_string())
}

// Replaces the hidden fetch page with one that asks for `file_id`'s link. Hold `free_link_lock` while it is open.
fn open_fetch_page(app: &AppHandle, page: &Url, file_id: u64) -> Result<WebviewWindow, String> {
    if let Some(old) = app.get_webview_window(FETCH_LABEL) {
        let _ = old.destroy();
    }
    nexus_browser::nexus_webview(app, FETCH_LABEL, page.clone())?
        .visible(false)
        .initialization_script(fetch_script(file_id))
        .build()
        .map_err(|error| format!("Could not start the Nexus session: {error}"))
}

/// Asks the hidden Nexus page for `file_id`'s link, so the request passes Cloudflare as the real browser.
/// Some(true) when Nexus gives a link, Some(false) for its signed-out reply, None when no reply came in time.
pub(super) async fn page_gives_link(app: &AppHandle, file_id: u64) -> Option<bool> {
    let _free_guard = free_link_lock().lock().await;
    let window = open_fetch_page(app, &game_page().ok()?, file_id).ok()?;
    let answer = first_page_reply(&window).await;
    let _ = window.destroy();
    answer
}

// Waits for the hidden page's first JSON reply, retrying past Cloudflare pages until LINK_TIMEOUT.
async fn first_page_reply(window: &WebviewWindow) -> Option<bool> {
    let deadline = Instant::now() + LINK_TIMEOUT;
    let mut last_retry = Instant::now();
    while Instant::now() < deadline {
        if let Some(body) = window.url().ok()?.fragment().and_then(parse_hash_payload) {
            if let Some(has_link) = reply_has_link(&body) {
                return Some(has_link);
            }
            if last_retry.elapsed() > Duration::from_secs(3) {
                last_retry = Instant::now();
                let _ = window.eval(RETRY_JS);
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    None
}

/// Route A: reqwest with the webview's Nexus cookies. None when it did not yield a link (signed out included).
async fn link_with_cookies(window: &WebviewWindow, page: &Url, file_id: u64) -> Option<String> {
    let cookies = window.cookies_for_url(page.clone()).ok()?;
    if cookies.is_empty() {
        return None;
    }
    let header = cookies.iter().map(|cookie| format!("{}={}", cookie.name(), cookie.value())).collect::<Vec<_>>().join("; ");
    let response = nexus_auth::http()
        .post(GENERATE_URL)
        .header("user-agent", BROWSER_USER_AGENT)
        .header("cookie", header)
        .header("x-requested-with", "XMLHttpRequest")
        .header("referer", page.as_str())
        .header("origin", "https://www.nexusmods.com")
        .timeout(Duration::from_secs(20))
        .form(&[("fid", file_id.to_string()), ("game_id", GAME_ID.to_string()), ("collection_id", "0".to_string())])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    parse_generate_url(&response.text().await.ok()?)
}

// Route B: the hidden page does the POST itself and returns the body through its URL fragment.
async fn link_via_page(window: &WebviewWindow) -> Result<String, String> {
    let deadline = Instant::now() + LINK_TIMEOUT;
    let mut last_retry = Instant::now();
    loop {
        if Instant::now() > deadline {
            return Err(LOGIN_REQUIRED.to_string());
        }
        let url = window.url().map_err(|error| format!("Nexus session window closed: {error}"))?;
        if let Some(body) = url.fragment().and_then(parse_hash_payload) {
            if let Some(link) = parse_generate_url(&body) {
                return Ok(link);
            }
            // Signed out or a Cloudflare page: clear and let the page try again shortly.
            if last_retry.elapsed() > Duration::from_secs(3) {
                last_retry = Instant::now();
                let _ = window.eval(RETRY_JS);
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

// Download refused for lack of a Nexus sign-in in this app; a browser's own Nexus sign-in does not carry over.
const LOGIN_REQUIRED: &str =
    "NEXUS_LOGIN_REQUIRED: Sign in to Nexus Mods in this app to download. Your browser's Nexus sign-in is separate.";

// JS run on retry: clears the fragment and re-invokes the page's stored fetch.
const RETRY_JS: &str = "history.replaceState(null,'',location.pathname+location.search);if(window.__gcRun)window.__gcRun();";

// Verifies that the downloaded byte count matches both HTTP Content-Length and Nexus metadata size when known.
fn check_download_size(received: u64, content_length: Option<u64>, expected_bytes: u64) -> Result<(), String> {
    if let Some(len) = content_length.filter(|len| *len > 0)
        && received != len
    {
        return Err(format!("Download was incomplete (got {received} of {len} bytes)."));
    }
    if expected_bytes > 0 && received != expected_bytes {
        return Err(format!("Downloaded file size ({received} bytes) does not match Nexus metadata ({expected_bytes} bytes)."));
    }
    Ok(())
}

// Streams a URL to `target`, emitting progress and checking the final size.
async fn stream_to_file(
    app: &AppHandle,
    base: &Progress,
    url: &str,
    target: &Path,
    expected_bytes: u64,
) -> Result<(), String> {
    let response = nexus_hosts::download_client()
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Download failed: {}", error.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("Download server returned HTTP {}.", response.status()));
    }
    let content_length = response.content_length();
    let total = content_length.unwrap_or(expected_bytes);
    if total > MAX_DOWNLOAD_BYTES {
        return Err("The download is larger than the allowed maximum.".to_string());
    }
    let mut file = tokio::fs::File::create(target).await.map_err(|error| format!("Could not write {}: {error}", target.display()))?;
    let mut stream = response.bytes_stream();
    let (mut received, mut last_emit) = (0u64, Instant::now());
    emit(app, base, "downloading", 0, total);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("Download interrupted: {}", error.without_url()))?;
        file.write_all(&chunk).await.map_err(|error| format!("Could not write download: {error}"))?;
        received += chunk.len() as u64;
        if received > MAX_DOWNLOAD_BYTES {
            return Err("The download is larger than the allowed maximum.".to_string());
        }
        if last_emit.elapsed() > Duration::from_millis(250) {
            last_emit = Instant::now();
            emit(app, base, "downloading", received, total);
        }
    }
    file.flush().await.map_err(|error| error.to_string())?;
    check_download_size(received, content_length, expected_bytes)?;
    emit(app, base, "downloading", received, total.max(received));
    Ok(())
}

// File name from a download URL: last path segment, percent-decoded, unsafe chars replaced.
pub fn file_name_from_url(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let last = path.rsplit('/').next().unwrap_or("");
    safe_file_name(&percent_decode_str(last).decode_utf8_lossy())
}

// Keeps a plain file name: no separators or reserved characters.
pub fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '%') { '_' } else { ch })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() { "download".to_string() } else { trimmed }
}

// What a downloaded file is, by magic bytes first and extension second.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Payload {
    Zip,
    SevenZip,
    Rar,
    RawMod,
    Unknown,
}

// Sniffs the payload type.
pub fn detect_payload(head: &[u8], file_name: &str) -> Payload {
    if head.starts_with(b"PK\x03\x04") {
        return Payload::Zip;
    }
    if head.starts_with(b"7z\xBC\xAF\x27\x1C") {
        return Payload::SevenZip;
    }
    if head.starts_with(b"Rar!") {
        return Payload::Rar;
    }
    let lowered = file_name.to_lowercase();
    if lowered.ends_with(".fbmod") || lowered.ends_with(".fbcollection") {
        return Payload::RawMod;
    }
    Payload::Unknown
}

// True for the files Battlefront mod installs keep.
pub(super) fn is_mod_file(name: &str) -> bool {
    let lowered = name.to_lowercase();
    lowered.ends_with(".fbmod") || lowered.ends_with(".fbcollection")
}

/// Prefix of the hidden folders installs write into before their files move into the mods folder.
const STAGING_PREFIX: &str = ".installing-";
/// Chunk size for copies that report progress.
const COPY_CHUNK: usize = 1024 * 1024;

/// A hidden folder inside the mods folder that an install writes into, so the library never lists a half-written
/// mod. It is removed, with anything an unfinished install left in it, when dropped.
pub(super) struct Staging {
    path: PathBuf,
}

impl Staging {
    /// Creates a fresh staging folder in `dir` (same volume, so finished files move in by rename).
    pub(super) fn new(dir: &Path) -> Result<Self, String> {
        let path = dir.join(format!("{STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).map_err(|error| format!("Could not create {}: {error}", path.display()))?;
        Ok(Self { path })
    }

    /// The staging folder.
    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Staging {
    /// Deletes the folder and whatever an unfinished install left in it.
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

// Extracts or copies the download into a staging folder, then moves every file into `dir` at once; returns the
// installed paths. `progress` gets (bytes written, bytes expected), the latter 0 when unknown.
pub fn install_download(
    temp: &Path,
    dir: &Path,
    file_name: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    let mut head = [0u8; 8];
    let read = File::open(temp).and_then(|mut file| file.read(&mut head)).map_err(|error| format!("Could not read the download: {error}"))?;
    let staging = Staging::new(dir)?;
    let stage = staging.path();
    let staged = match detect_payload(&head[..read], file_name) {
        Payload::Zip => extract_zip(temp, stage, dir, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::RawMod => vec![install_raw(temp, stage, dir, file_name, progress)?],
        Payload::SevenZip => {
            return Err("This file is a .7z archive, which is not supported yet. Extract it manually into the mods folder.".to_string());
        }
        Payload::Rar => super::unrar::extract_rar(temp, stage, dir, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::Unknown => return Err("The download is not a mod archive (.zip, .fbmod, or .fbcollection).".to_string()),
    };
    move_into(&staged, dir)
}

// Copies a downloaded .fbmod or .fbcollection into the staging folder; refused when `dir` already has that name.
fn install_raw(temp: &Path, stage: &Path, dir: &Path, file_name: &str, progress: &mut dyn FnMut(u64, u64)) -> Result<PathBuf, String> {
    refuse_taken(dir, file_name)?;
    let target = stage.join(file_name);
    let mut out = create_mod_file(&target)?;
    let total = fs::metadata(temp).map(|meta| meta.len()).unwrap_or(0);
    File::open(temp)
        .and_then(|mut source| copy_counted(&mut source, &mut out, &mut |written| progress(written, total)))
        .map_err(|error| format!("Could not install {}: {error}", target.display()))?;
    Ok(target)
}

// Moves staged files into `dir`, refusing any name already there; a failed move takes back the files already moved.
fn move_into(files: &[PathBuf], dir: &Path) -> Result<Vec<PathBuf>, String> {
    let targets: Vec<PathBuf> = files.iter().map(|file| dir.join(file.file_name().unwrap_or_default())).collect();
    if let Some(taken) = targets.iter().find(|target| target.exists()) {
        return Err(already_installed(taken));
    }
    let mut moved = Vec::with_capacity(targets.len());
    for (from, to) in files.iter().zip(&targets) {
        if let Err(error) = fs::rename(from, to) {
            for path in &moved {
                let _ = fs::remove_file(path);
            }
            return Err(format!("Could not install {}: {error}", to.display()));
        }
        moved.push(to.clone());
    }
    Ok(moved)
}

// Refuses a mod file name the mods folder already holds. A download never replaces a mod already there, so a link
// cannot swap a trusted mod for another file of the same name.
pub(super) fn refuse_taken(dir: &Path, name: &str) -> Result<(), String> {
    let existing = dir.join(name);
    if existing.exists() { Err(already_installed(&existing)) } else { Ok(()) }
}

// Copies `reader` into `writer` in chunks, telling `on_bytes` the running total after each one.
pub(super) fn copy_counted(reader: &mut dyn Read, writer: &mut dyn Write, on_bytes: &mut dyn FnMut(u64)) -> io::Result<u64> {
    let mut buffer = vec![0u8; COPY_CHUNK];
    let mut written = 0u64;
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => return Ok(written),
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        writer.write_all(&buffer[..read])?;
        written += read as u64;
        on_bytes(written);
    }
}

// Creates a new mod file, never over one already there.
pub(super) fn create_mod_file(target: &Path) -> Result<File, String> {
    OpenOptions::new().write(true).create_new(true).open(target).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            already_installed(target)
        } else {
            format!("Could not write {}: {error}", target.display())
        }
    })
}

// Why a download whose file is already in the mods folder was not installed.
pub(super) fn already_installed(target: &Path) -> String {
    let name = target.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    format!("A mod file named {name} is already in the mods folder. Remove it first to install this download.")
}

// Extracts .fbmod/.fbcollection entries flat into `stage` with size caps. Every name is checked against `dir` before
// anything is written; real bytes are counted (declared sizes only feed the progress total).
fn extract_zip(
    zip_path: &Path,
    stage: &Path,
    dir: &Path,
    max_entry: u64,
    max_total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    let file = File::open(zip_path).map_err(|error| format!("Could not open the archive: {error}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|error| format!("The archive is damaged: {error}"))?;
    let (mut wanted, mut seen, mut expected) = (Vec::new(), HashSet::new(), 0u64);
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| format!("The archive is damaged: {error}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = entry.enclosed_name().and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned())) else { continue };
        if !is_mod_file(&name) {
            continue;
        }
        let name = safe_file_name(&name);
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("The archive contains more than one file named {name}."));
        }
        refuse_taken(dir, &name)?;
        expected += entry.size();
        wanted.push((index, name));
    }
    if wanted.is_empty() {
        return Err("The archive contains no .fbmod or .fbcollection files.".to_string());
    }
    let (mut total, mut installed) = (0u64, Vec::with_capacity(wanted.len()));
    for (index, name) in wanted {
        let mut entry = archive.by_index(index).map_err(|error| format!("The archive is damaged: {error}"))?;
        let target = stage.join(&name);
        let mut out = create_mod_file(&target)?;
        let budget = max_entry.min(max_total - total);
        let done = total;
        let written = copy_counted(&mut (&mut entry).take(budget + 1), &mut out, &mut |bytes| progress(done + bytes, expected))
            .map_err(|error| format!("Could not extract {name}: {error}"))?;
        if written > budget {
            return Err("The archive expands beyond the allowed size.".to_string());
        }
        total += written;
        installed.push(target);
    }
    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // Fresh temp directory per test.
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gc-nexus-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    // Partial downloads and unfinished install folders a crash left behind are removed; finished files stay.
    #[test]
    fn partial_downloads_left_by_a_crash_are_removed() {
        let dir = temp_dir("partials");
        fs::write(dir.join(".nexus-1-2-abc.part"), b"half").unwrap();
        fs::write(dir.join("kept.fbmod"), b"whole").unwrap();
        fs::create_dir(dir.join(".installing-abc")).unwrap();
        fs::write(dir.join(".installing-abc").join("half.fbmod"), b"half").unwrap();
        assert_eq!(remove_partial_downloads(&dir), 2);
        assert!(dir.join("kept.fbmod").is_file() && !dir.join(".nexus-1-2-abc.part").exists());
        assert!(!dir.join(".installing-abc").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    // An unreadable index is kept aside, not overwritten with one entry, so the other mods' Nexus ids can be recovered.
    #[test]
    fn a_corrupt_download_index_is_not_overwritten_by_the_next_install() {
        let dir = temp_dir("corrupt-index");
        fs::write(dir.join(INDEX_FILE), br#"{"1:1":["a.fbmod"],"2:2":["b.fb"#).unwrap();
        record_install(&dir, 3, 3, &[dir.join("c.fbmod")]);
        let kept = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .any(|entry| fs::read_to_string(entry.path()).unwrap_or_default().contains("\"1:1\""));
        let _ = fs::remove_dir_all(&dir);
        assert!(kept, "a corrupt index was replaced and every other mod's Nexus id was lost");
    }

    // Writing the index leaves no partial file behind: the new index replaces the old one in one step.
    #[test]
    fn the_download_index_is_written_through_a_temp_file() {
        let dir = temp_dir("atomic-index");
        record_install(&dir, 1, 1, &[dir.join("a.fbmod")]);
        let names: Vec<String> = fs::read_dir(&dir).unwrap().filter_map(|entry| entry.ok()).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(names, vec![INDEX_FILE.to_owned()], "unexpected files after an index write: {names:?}");
    }

    #[test]
    fn parses_premium_and_free_replies() {
        let body = serde_json::json!([{ "name": "Nexus CDN", "short_name": "Nexus CDN", "URI": "https://cdn/x.zip" }]);
        assert_eq!(parse_premium_link(&body).as_deref(), Some("https://cdn/x.zip"));
        assert_eq!(parse_premium_link(&serde_json::json!([])), None);
        assert_eq!(parse_generate_url(r#"{"url":"https://cdn/a.zip?x=1"}"#).as_deref(), Some("https://cdn/a.zip?x=1"));
        assert_eq!(parse_generate_url("[]"), None);
        assert_eq!(parse_generate_url("<html>cf</html>"), None);
    }

    // Only JSON replies settle a sign-in check; Cloudflare's HTML page does not.
    #[test]
    fn link_reply_tells_signed_in_from_signed_out() {
        assert_eq!(reply_has_link(r#"{"url":"https://cdn/a.zip"}"#), Some(true));
        assert_eq!(reply_has_link("[]"), Some(false));
        assert_eq!(reply_has_link("<html>cf</html>"), None);
    }

    // A recorded install is reused only while every file is still on disk.
    #[test]
    fn recorded_install_needs_every_file() {
        let dir = temp_dir("index");
        let a = dir.join("a.fbmod");
        fs::write(&a, b"x").unwrap();
        assert!(recorded_install(&dir, 7, 9).is_none());
        record_install(&dir, 7, 9, &[a.clone()]);
        assert_eq!(recorded_install(&dir, 7, 9), Some(vec![a.clone()]));
        assert!(recorded_install(&dir, 7, 10).is_none());
        fs::remove_file(&a).unwrap();
        assert!(recorded_install(&dir, 7, 9).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_fragment_payload() {
        let fragment = format!("{HASH_PREFIX}%7B%22url%22%3A%22https%3A%2F%2Fcdn%2Fa.zip%22%7D");
        let body = parse_hash_payload(&fragment).unwrap();
        assert_eq!(parse_generate_url(&body).as_deref(), Some("https://cdn/a.zip"));
        assert_eq!(parse_hash_payload("other=1"), None);
    }

    #[test]
    fn names_are_made_safe() {
        assert_eq!(file_name_from_url("https://cdn.nexus/mods/My%20Mod%2050%25-1-2.zip?md5=x&expires=1"), "My Mod 50_-1-2.zip");
        assert_eq!(safe_file_name("../evil:name.fbmod"), "_evil_name.fbmod");
        assert_eq!(safe_file_name(".."), "download");
    }

    #[test]
    fn payload_is_sniffed() {
        assert_eq!(detect_payload(b"PK\x03\x04rest", "a.bin"), Payload::Zip);
        assert_eq!(detect_payload(b"Rar!\x1a", "a.rar"), Payload::Rar);
        assert_eq!(detect_payload(b"7z\xBC\xAF\x27\x1C", "a.7z"), Payload::SevenZip);
        assert_eq!(detect_payload(b"Frosty", "Mod.FBMOD"), Payload::RawMod);
        assert_eq!(detect_payload(b"junk", "a.exe"), Payload::Unknown);
    }

    #[test]
    fn zip_extracts_only_mod_files_flat() {
        let dir = temp_dir("zip");
        let zip_path = dir.join("in.zip");
        {
            let mut writer = zip::ZipWriter::new(File::create(&zip_path).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            writer.start_file("pack/One.fbmod", options).unwrap();
            writer.write_all(b"one").unwrap();
            writer.start_file("readme.txt", options).unwrap();
            writer.write_all(b"hi").unwrap();
            writer.start_file("../escape.fbcollection", options).unwrap();
            writer.write_all(b"two").unwrap();
            writer.finish().unwrap();
        }
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let installed = install_download(&zip_path, &out, "in.zip", &mut |_, _| {}).unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(fs::read(out.join("One.fbmod")).unwrap(), b"one");
        assert!(!out.join("readme.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    // Builds a zip at `path` from (name, bytes) entries.
    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = zip::ZipWriter::new(File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    // Oversized entries and totals are refused; progress reaches every byte written.
    #[test]
    fn zip_size_caps_apply() {
        let dir = temp_dir("caps");
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("a.fbmod", &[1u8; 64]), ("b.fbmod", &[2u8; 64])]);
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let none = &mut |_: u64, _: u64| {};
        assert!(extract_zip(&zip_path, Staging::new(&out).unwrap().path(), &out, 32, 1000, none).is_err());
        assert!(extract_zip(&zip_path, Staging::new(&out).unwrap().path(), &out, 64, 100, none).is_err());
        let staging = Staging::new(&out).unwrap();
        let mut seen = 0;
        assert_eq!(extract_zip(&zip_path, staging.path(), &out, 64, 128, &mut |written, _| seen = seen.max(written)).unwrap().len(), 2);
        assert_eq!(seen, 128);
        let _ = fs::remove_dir_all(&dir);
    }

    // Two entries with the same leaf name fail instead of overwriting.
    #[test]
    fn zip_leaf_collisions_fail() {
        let dir = temp_dir("collide");
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("x/Same.fbmod", b"1"), ("y/same.FBMOD", b"2")]);
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let staging = Staging::new(&out).unwrap();
        assert!(extract_zip(&zip_path, staging.path(), &out, 100, 100, &mut |_, _| {}).unwrap_err().contains("more than one"));
        assert_eq!(fs::read_dir(staging.path()).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    // Only https Nexus download hosts are accepted.
    #[test]
    fn download_url_check() {
        assert!(check_download_url("https://cf-files.nexusmods.com/a.zip?x=1").is_ok());
        assert!(check_download_url("http://127.0.0.1/a.zip").is_err());
        assert!(check_download_url("https://evil.example/a.zip").is_err());
    }

    // A second lock for the same file is refused until the first drops.
    #[test]
    fn download_lock_is_exclusive() {
        let first = DownloadLock::acquire(9001, 1).unwrap();
        assert!(DownloadLock::acquire(9001, 1).is_err());
        assert!(DownloadLock::acquire(9001, 2).is_ok());
        drop(first);
        assert!(DownloadLock::acquire(9001, 1).is_ok());
    }

    // A download never replaces a mod file already in the folder, and leaves that file as it was.
    #[test]
    fn installs_never_overwrite_an_existing_mod_file() {
        let dir = temp_dir("existing");
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("Cool.fbmod"), b"trusted").unwrap();
        let src = dir.join("src.part");
        fs::write(&src, b"Frosty-other").unwrap();
        assert!(install_download(&src, &out, "Cool.fbmod", &mut |_, _| {}).unwrap_err().contains("already in the mods folder"));
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("New.fbmod", b"new"), ("pack/Cool.fbmod", b"swapped")]);
        assert!(install_download(&zip_path, &out, "in.zip", &mut |_, _| {}).unwrap_err().contains("Cool.fbmod"));
        assert_eq!(fs::read(out.join("Cool.fbmod")).unwrap(), b"trusted");
        assert!(!out.join("New.fbmod").exists(), "a refused archive left part of its files behind");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 1, "an install left its staging folder behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn raw_mod_is_copied_and_7z_rejected() {
        let dir = temp_dir("raw");
        let src = dir.join("src.part");
        fs::write(&src, b"Frosty-bytes").unwrap();
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let installed = install_download(&src, &out, "Cool.fbmod", &mut |_, _| {}).unwrap();
        assert_eq!(installed, vec![out.join("Cool.fbmod")]);
        fs::write(&src, b"7z\xBC\xAF\x27\x1C....").unwrap();
        assert!(install_download(&src, &out, "x.7z", &mut |_, _| {}).unwrap_err().contains(".7z"));
        fs::write(&src, b"Rar!\x1a\x07\x00not-an-archive").unwrap();
        let rar = install_download(&src, &out, "x.rar", &mut |_, _| {}).unwrap_err();
        assert!(!rar.contains("not supported yet"), "{rar}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fetch_script_targets_file() {
        let script = fetch_script(26828);
        assert!(script.contains("fid=26828&game_id=2229&collection_id=0"));
        assert!(script.contains(GENERATE_URL));
    }

    #[test]
    fn download_size_check_rejects_truncated_or_mismatched_files() {
        assert!(check_download_size(100, Some(100), 100).is_ok());
        assert!(check_download_size(100, None, 0).is_ok());
        assert!(check_download_size(90, Some(100), 100).unwrap_err().contains("incomplete"));
        assert!(check_download_size(100, Some(100), 120).unwrap_err().contains("Nexus metadata"));
    }
}
