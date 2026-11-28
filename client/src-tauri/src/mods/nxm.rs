// Routes nxm:// links from Nexus "Mod Manager Download" buttons into the normal download pipeline.
use tauri::{AppHandle, Manager, Url};

use super::nexus_download::{nexus_download, nexus_download_nxm};
use super::nexus_hosts::{parse_nxm_link, NxmLink};

// Starts one download per valid nxm link from the player's browser and brings the main window forward.
pub fn handle_urls(app: &AppHandle, urls: &[Url]) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focus();
    }
    // Non-Battlefront or malformed links are ignored; the download pipeline reports its own failures.
    for link in urls.iter().filter_map(parse_nxm_link) {
        start(app, link);
    }
}

/// Downloads and installs the file one nxm link names, in the background.
pub fn start(app: &AppHandle, link: NxmLink) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Links with Nexus's key can use a stored API key; the others go through the app's Nexus session.
        let _ = if link.auth.is_some() {
            nexus_download_nxm(app, link).await
        } else {
            nexus_download(app, link.mod_id, link.file_id, None).await
        };
    });
}
