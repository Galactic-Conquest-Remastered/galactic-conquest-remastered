// In-app Nexus Mods window: an app toolbar over the Nexus page, sharing the app's Nexus session, installing Manual
// Download files, and blocking ad and tracker hosts.
use std::sync::{Mutex, OnceLock};

use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl,
    WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use tauri_plugin_opener::OpenerExt;

use super::nexus_auth::{self, GAME_DOMAIN};
use super::nexus_hosts::{is_download_url, parse_nxm_link, NxmLink};
use super::{nexus_download, nexus_session, nxm};

/// Label of the native Nexus window that holds the toolbar and the page.
pub const WINDOW_LABEL: &str = "nexus-browser";
/// Label of the webview showing Nexus pages.
pub const LABEL: &str = "nexus-page";
/// Label of the app toolbar webview above the page.
pub const TOOLBAR_LABEL: &str = "nexus-toolbar";
// Toolbar height in logical pixels.
const TOOLBAR_HEIGHT: f64 = 48.0;
// App page the toolbar webview loads.
const TOOLBAR_PATH: &str = "index.html?view=nexus-toolbar";

// Mod and file id whose download start closes the window (set when a sync row opened it).
static CLOSE_ON_DOWNLOAD: Mutex<Option<(u64, u64)>> = Mutex::new(None);
/// Battlefront II mod list, where the window starts.
pub const HOME_URL: &str = "https://www.nexusmods.com/games/starwarsbattlefront22017/mods";

// Ad, bidding, and tracking hosts seen on Nexus mod pages (2026-11-22); each also covers its subdomains.
const BLOCKED_DOMAINS: &[&str] = &[
    "intergient.com", "intergi.com", "playwire.com", "doubleclick.net", "googlesyndication.com", "googleadservices.com",
    "googletagservices.com", "imasdk.googleapis.com", "fundingchoicesmessages.google.com", "2mdn.net",
    "amazon-adsystem.com", "adnxs.com", "pubmatic.com", "rubiconproject.com", "openx.net", "openxcdn.net", "criteo.com",
    "criteo.net", "casalemedia.com", "indexww.com", "3lift.com", "sharethrough.com", "media.net", "gumgum.com",
    "seedtag.com", "smilewanted.com", "richaudience.com", "cootlogix.com", "ex.co", "channelexco.com",
    "bounceexchange.com", "btloader.com", "confiant-integrations.net", "id5-sync.com", "id5-tech.io", "intentiq.com",
    "liadm.com", "rlcdn.com", "crwdcntrl.net", "ad.gt", "adsrvr.org", "quantserve.com", "quantcount.com", "hotjar.com",
    "hotjar.io", "mxpnl.com", "eyeota.net", "tapad.com", "agkn.com", "turn.com", "everesttech.net", "stackadapt.com",
    "sonobi.com", "360yield.com", "kargo.com", "33across.com", "creativecdn.com", "fastclick.net", "durationmedia.net",
    "wknd.ai", "optable.co", "privacymanager.io", "ccgateway.net", "marphezis.com", "hadronid.net", "redditstatic.com",
    "alb.reddit.com", "pixel-config.reddit.com", "fourlevelsgame.com", "html-load.cc", "ad-delivery.net",
    "dns-finder.com", "rqtrk.eu", "analytics.yahoo.com",
];

// Hides the empty ad slots left behind once their hosts are blocked.
const HIDE_AD_SLOTS_JS: &str = "(function(){var css='.ads-holder,.ad,[class^=\"ad-vertical_sticky\"],[id^=\"google_ads\"]\
{display:none!important}';var add=function(){if(document.getElementById('gc-hide-ads'))return;var s=document.createElement('style');\
s.id='gc-hide-ads';s.textContent=css;(document.head||document.documentElement).appendChild(s);};\
if(document.documentElement)add();document.addEventListener('DOMContentLoaded',add);})();";

// Text shown when a manual download comes from a page without a file id.
const NO_FILE_ID: &str = "Could not tell which Nexus file this is. Start Manual Download from the mod's Files tab.";

/// What the Nexus window does with a page it is asked to open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavAction {
    /// A Nexus page or file host: open it here.
    Allow,
    /// A Mod Manager Download (nxm) link, with its Battlefront II file when it names one: not supported.
    ModManagerLink(Option<NxmLink>),
    /// Any other web page: open it in the player's browser.
    External,
    /// Anything else: ignore it.
    Block,
}

/// Decides what a navigation or new-window request in the Nexus window does.
pub fn nav_action(url: &Url) -> NavAction {
    if url.scheme().eq_ignore_ascii_case("nxm") {
        return NavAction::ModManagerLink(parse_nxm_link(url));
    }
    match url.scheme() {
        "https" if is_download_url(url) => NavAction::Allow,
        "http" | "https" => NavAction::External,
        "about" | "data" | "blob" => NavAction::Allow,
        _ => NavAction::Block,
    }
}

/// Battlefront II mod and file ids of a Nexus files-tab page (`.../mods/<id>?tab=files&file_id=<fid>`).
pub fn download_ids(page: &Url) -> Option<(u64, u64)> {
    if !is_download_url(page) {
        return None;
    }
    let segments: Vec<&str> = page.path_segments()?.collect();
    let mods_at = segments.iter().position(|segment| *segment == "mods")?;
    let game = segments.get(mods_at.checked_sub(1)?)?;
    if !game.eq_ignore_ascii_case(GAME_DOMAIN) {
        return None;
    }
    let mod_id = segments.get(mods_at + 1)?.parse::<u64>().ok().filter(|id| *id > 0)?;
    let file_id = page
        .query_pairs()
        .find(|(name, _)| name == "file_id")
        .and_then(|(_, value)| value.parse::<u64>().ok())
        .filter(|id| *id > 0)?;
    Some((mod_id, file_id))
}

// Chromium switches for every Nexus webview. All of them share one profile, so they must share these switches too.
fn browser_args() -> &'static str {
    static ARGS: OnceLock<String> = OnceLock::new();
    ARGS.get_or_init(|| {
        let rules: Vec<String> = BLOCKED_DOMAINS
            .iter()
            .flat_map(|domain| [format!("MAP {domain} ~NOTFOUND"), format!("MAP *.{domain} ~NOTFOUND")])
            .collect();
        // wry's defaults, which a custom argument list replaces.
        format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --host-resolver-rules=\"{}\"", rules.join(","))
    })
}

/// A hidden window on the app's Nexus profile, with ad hosts blocked. Every Nexus window must be built through this.
pub fn nexus_webview<'a>(app: &'a AppHandle, label: &str, url: Url) -> Result<WebviewWindowBuilder<'a, Wry, AppHandle>, String> {
    Ok(WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .data_directory(nexus_auth::webview_data_dir(app)?)
        .additional_browser_args(browser_args()))
}

// A child webview on the app's Nexus profile, with ad hosts blocked; same profile and switches as `nexus_webview`.
fn nexus_child(app: &AppHandle, label: &str, url: Url) -> Result<WebviewBuilder<Wry>, String> {
    Ok(WebviewBuilder::new(label, WebviewUrl::External(url))
        .data_directory(nexus_auth::webview_data_dir(app)?)
        .additional_browser_args(browser_args()))
}

// The Battlefront II mod list.
pub fn home_url() -> Url {
    Url::parse(HOME_URL).expect("HOME_URL is a valid URL")
}

/// The Nexus page webview while the window is open.
pub fn page(app: &AppHandle) -> Option<Webview> {
    app.get_webview(LABEL)
}

/// True while the Nexus window is open.
pub fn is_open(app: &AppHandle) -> bool {
    app.get_window(WINDOW_LABEL).is_some()
}

/// Closes the Nexus window, if open.
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        let _ = window.close();
    }
}

/// Shows the Nexus window, opening it if needed; `url` (a Nexus page) replaces the current page. Call it off the
/// main thread: adding the webviews waits on it.
pub fn open(app: &AppHandle, url: Option<Url>) -> Result<Webview, String> {
    if let (Some(window), Some(page)) = (app.get_window(WINDOW_LABEL), page(app)) {
        if let Some(url) = url {
            page.navigate(url).map_err(|error| error.to_string())?;
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(page);
    }
    let window = WindowBuilder::new(app, WINDOW_LABEL)
        .title("Nexus Mods")
        .inner_size(1280.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .build()
        .map_err(|error| format!("Could not open the Nexus window: {error}"))?;
    let size = window.inner_size().map_err(|error| error.to_string())?.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    let page_builder = match page_builder(app, url.unwrap_or_else(home_url)) {
        Ok(builder) => builder,
        Err(error) => {
            let _ = window.destroy();
            return Err(error);
        }
    };
    let toolbar = WebviewBuilder::new(TOOLBAR_LABEL, WebviewUrl::App(TOOLBAR_PATH.into()));
    let built = window
        .add_child(toolbar, LogicalPosition::new(0.0, 0.0), LogicalSize::new(size.width, TOOLBAR_HEIGHT))
        .and_then(|_| {
            window.add_child(
                page_builder,
                LogicalPosition::new(0.0, TOOLBAR_HEIGHT),
                LogicalSize::new(size.width, (size.height - TOOLBAR_HEIGHT).max(0.0)),
            )
        });
    let page = match built {
        Ok(page) => page,
        Err(error) => {
            let _ = window.destroy();
            return Err(format!("Could not open the Nexus window: {error}"));
        }
    };
    let layout_window = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(size) => lay_out(&layout_window, *size),
        WindowEvent::Destroyed => forget_close_target(),
        _ => {}
    });
    Ok(page)
}

// The Nexus page webview: ad slots hidden, outside links sent away, downloads installed, session checked on load.
fn page_builder(app: &AppHandle, url: Url) -> Result<WebviewBuilder<Wry>, String> {
    let nav_app = app.clone();
    let popup_app = app.clone();
    Ok(nexus_child(app, LABEL, url)?
        .initialization_script(HIDE_AD_SLOTS_JS)
        .on_navigation(move |url| follow(&nav_app, url))
        .on_new_window(move |url, _features| {
            if follow(&popup_app, &url) {
                navigate_later(&popup_app, url);
            }
            NewWindowResponse::Deny
        })
        .on_download(|webview, event| match event {
            DownloadEvent::Requested { url, .. } if is_download_url(&url) => {
                let (app, url) = (webview.app_handle().clone(), url.clone());
                tauri::async_runtime::spawn(install_manual_download(app, webview, url));
                false
            }
            _ => true,
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let app = webview.app_handle().clone();
                tauri::async_runtime::spawn(async move { nexus_session::refresh(&app, &webview).await });
            }
        }))
}

// Keeps the toolbar a fixed strip on top and the page filling the rest of the window.
fn lay_out(window: &Window, size: PhysicalSize<u32>) {
    let bar = (TOOLBAR_HEIGHT * window.scale_factor().unwrap_or(1.0)).round() as u32;
    let rect = |y: u32, height: u32| Rect {
        position: PhysicalPosition::new(0, y as i32).into(),
        size: PhysicalSize::new(size.width, height).into(),
    };
    for webview in window.webviews() {
        let bounds = if webview.label() == TOOLBAR_LABEL { rect(0, bar) } else { rect(bar, size.height.saturating_sub(bar)) };
        let _ = webview.set_bounds(bounds);
    }
}

// Drops the pending close-on-download target.
fn forget_close_target() {
    if let Ok(mut target) = CLOSE_ON_DOWNLOAD.lock() {
        *target = None;
    }
}

/// Called when any Nexus download starts; closes the window when it is the file a sync row opened it for.
pub fn download_started(app: &AppHandle, mod_id: u64, file_id: u64) {
    let matched = CLOSE_ON_DOWNLOAD
        .lock()
        .map(|mut target| {
            let hit = *target == Some((mod_id, file_id));
            if hit {
                *target = None;
            }
            hit
        })
        .unwrap_or(false);
    if matched {
        close(app);
    }
}

// Acts on a navigation; true when the window should load the page itself.
fn follow(app: &AppHandle, url: &Url) -> bool {
    match nav_action(url) {
        NavAction::Allow => true,
        NavAction::ModManagerLink(link) => {
            nxm::refuse(app, link);
            false
        }
        NavAction::External => {
            let _ = app.opener().open_url(url.as_str(), None::<&str>);
            false
        }
        NavAction::Block => false,
    }
}

// Loads a page a link wanted in a new window into the Nexus window instead, outside the webview's own callback.
fn navigate_later(app: &AppHandle, url: Url) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(page) = page(&app) {
            let _ = page.navigate(url);
        }
    });
}

// Installs a file the page tried to download itself, using the mod and file ids of the page it came from.
async fn install_manual_download(app: AppHandle, webview: tauri::Webview, url: Url) {
    match webview.url().ok().as_ref().and_then(download_ids) {
        Some((mod_id, file_id)) => {
            let _ = nexus_download::nexus_download_direct(app, mod_id, file_id, url.to_string()).await;
        }
        None => nexus_download::report_failure(&app, 0, 0, NO_FILE_ID),
    }
}

/// Opens the Nexus window, at `url` when it is a Nexus page. With `close_on_download`, a files-tab `url` names a file
/// whose download start closes the window again.
#[tauri::command]
pub async fn nexus_browser_open(app: AppHandle, url: Option<String>, close_on_download: Option<bool>) -> Result<(), String> {
    let target = url.as_deref().and_then(|text| Url::parse(text).ok()).filter(|url| nav_action(url) == NavAction::Allow);
    let close_after = target.as_ref().filter(|_| close_on_download == Some(true)).and_then(download_ids);
    if let Ok(mut pending) = CLOSE_ON_DOWNLOAD.lock() {
        *pending = close_after;
    }
    open(&app, target).map(|_| ())
}

/// Moves the Nexus page back or forward in its history (toolbar buttons).
#[tauri::command]
pub fn nexus_browser_history(app: AppHandle, forward: bool) -> Result<(), String> {
    let page = page(&app).ok_or("The Nexus window is closed.")?;
    page.eval(if forward { "history.forward()" } else { "history.back()" }).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn nexus_pages_stay_and_other_sites_leave() {
        assert_eq!(nav_action(&url("https://www.nexusmods.com/games/starwarsbattlefront22017/mods")), NavAction::Allow);
        assert_eq!(nav_action(&url("https://users.nexusmods.com/auth/sign_in")), NavAction::Allow);
        assert_eq!(nav_action(&url("https://supporter-files.nexus-cdn.com/2229/3658/a.zip")), NavAction::Allow);
        assert_eq!(nav_action(&url("https://www.youtube.com/watch?v=x")), NavAction::External);
        assert_eq!(nav_action(&url("http://www.nexusmods.com/")), NavAction::External);
        assert_eq!(nav_action(&url("javascript:alert(1)")), NavAction::Block);
    }

    #[test]
    fn mod_manager_links_are_refused_not_followed() {
        let action = nav_action(&url("nxm://starwarsbattlefront22017/mods/3658/files/34662?key=k&expires=1"));
        assert_eq!(action, NavAction::ModManagerLink(Some(NxmLink { mod_id: 3658, file_id: 34662 })));
        assert_eq!(nav_action(&url("nxm://skyrim/mods/1/files/2")), NavAction::ModManagerLink(None));
    }

    #[test]
    fn files_tab_gives_mod_and_file_ids() {
        let ids = |text: &str| download_ids(&url(text));
        assert_eq!(ids("https://www.nexusmods.com/starwarsbattlefront22017/mods/3658?tab=files&file_id=34662"), Some((3658, 34662)));
        assert_eq!(ids("https://www.nexusmods.com/games/starwarsbattlefront22017/mods/3658?tab=files&file_id=34662"), Some((3658, 34662)));
        assert_eq!(ids("https://www.nexusmods.com/starwarsbattlefront22017/mods/3658?tab=files"), None);
        assert_eq!(ids("https://www.nexusmods.com/skyrim/mods/3658?file_id=1"), None);
        assert_eq!(ids("https://example.com/starwarsbattlefront22017/mods/3658?file_id=1"), None);
    }

    #[test]
    fn every_blocked_domain_maps_itself_and_subdomains() {
        let args = browser_args();
        assert!(args.contains("MAP doubleclick.net ~NOTFOUND,MAP *.doubleclick.net ~NOTFOUND"));
        assert!(!args.contains("nexusmods"));
    }
}
