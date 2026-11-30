// Tauri entry: Kyber CLI check, match launch, and a background Battlefront session.
mod app_log;
mod dev_paths;
mod direct_reach;
mod display;
mod eos;
mod galaxies;
mod host_auth;
mod host_secrets;
pub mod instance;
pub mod kyber_cli;
mod master_server;
mod mods;
mod plain_path;
mod saves;
mod tls_proxy;

#[cfg(windows)]
mod bf2_window;
#[cfg(windows)]
mod game_session;

use tauri::{Manager, RunEvent, WindowEvent};

// Whether Battlefront is the foreground window; the map holds its result banners while it is.
#[tauri::command]
fn battlefront_in_front() -> bool {
    game_in_front()
}

// True while the tracked game window is in front.
#[cfg(windows)]
fn game_in_front() -> bool {
    bf2_window::in_front()
}

// Non-Windows builds never track the game window.
#[cfg(not(windows))]
fn game_in_front() -> bool {
    false
}

// Returns the CLI bundle check captured when the shell started.
#[tauri::command]
fn kyber_setup(state: tauri::State<kyber_cli::KyberSetupReport>) -> kyber_cli::KyberSetupReport {
    state.inner().clone()
}

// Runs kyber_cli get_token (EA browser login when needed). Returns the persona when printed.
// A --no-game test instance skips it and goes by the Windows user name.
#[tauri::command]
async fn kyber_get_token(profile: tauri::State<'_, instance::Profile>) -> Result<kyber_cli::KyberIdentity, String> {
    if !profile.signs_in_to_kyber() {
        app_log::info("kyber", "sign-in skipped: Battlefront is off in this test instance");
        let windows_user = std::env::var("USERNAME").ok().filter(|name| !name.is_empty());
        return Ok(kyber_cli::KyberIdentity { persona_name: windows_user, kyber_user_id: None });
    }
    let result = run_blocking(|| kyber_cli::ensure_auth().map_err(|error| error.message)).await;
    match &result {
        Ok(identity) => app_log::info("kyber", &format!("signed in as {}", identity.persona_name.as_deref().unwrap_or("(no persona)"))),
        Err(message) => app_log::error("kyber", &format!("sign-in failed: {message}")),
    }
    result
}

// Stops the running get_token so the boot screen can start EA sign-in over. Its kyber_get_token call then fails.
#[tauri::command]
fn kyber_cancel_sign_in() {
    app_log::info("kyber", "sign-in restarted by the player");
    kyber_cli::cancel_sign_in();
}

// Writes one line from the web page into the app log (`level` is info, warn, or error).
#[tauri::command]
fn app_log(level: String, area: String, message: String) {
    app_log::write(app_log::Level::parse(&level), &format!("web:{area}"), &message);
}

// The app profile (normal app or a dev test instance) for the page's labels and game switch.
#[tauri::command]
fn app_profile(profile: tauri::State<instance::Profile>) -> instance::ProfileView {
    profile.view()
}

// Identity cached from the last get_token. kyberUserId stays empty until the CLI prints it.
#[tauri::command]
fn kyber_identity() -> kyber_cli::KyberIdentity {
    kyber_cli::identity()
}

// Brings the parked Battlefront window forward. The listen host is already in that process.
#[tauri::command]
async fn kyber_present_game() -> Result<(), String> {
    run_blocking(|| {
        present_game();
        Ok(())
    })
    .await
}

// Joins a live Kyber match; `maximize` brings the game forward. Password is passed only into the child environment on relaunch.
#[tauri::command]
async fn kyber_join_server(
    app: tauri::AppHandle,
    profile: tauri::State<'_, instance::Profile>,
    server_id: String,
    password: String,
    mods: Option<Vec<mods::ModIdentity>>,
    maximize: bool,
) -> Result<(), String> {
    profile.ensure_game_allowed()?;
    let mods = mods.unwrap_or_default();
    let app_for_game = app.clone();
    let relaunched = run_blocking(move || {
        if kyber_cli::is_shutting_down() {
            return Err("Application is closing.".to_string());
        }
        kyber_cli::join_match(&server_id, &password, &mods, |pid| begin_session(&app_for_game, pid)).map_err(|error| error.message)
    })
    .await?;
    if kyber_cli::is_shutting_down() {
        kyber_cli::stop();
        return Err("Application is closing.".to_string());
    }
    if maximize {
        present_game();
    } else if relaunched.is_some() {
        // A freshly started game would otherwise open in front by itself.
        resume_park();
    }
    Ok(())
}

// Leaves any active Kyber match (a game whose mods cannot load the menu stays on its server). With
// `minimize_game`, also minimizes Battlefront once and focuses our window.
#[tauri::command]
async fn show_main_window(app: tauri::AppHandle, minimize_game: bool) -> Result<(), String> {
    if let Err(error) = run_blocking(kyber_cli::leave_battle).await {
        app_log::error("battle", &error);
    }
    if !minimize_game {
        return Ok(());
    }
    resume_park();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "The main window is not open.".to_string())?;
    window.unminimize().map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

// Starts Battlefront through kyber_cli (or reuses the running session) and parks its window in the background;
// returns its pid, or none when the mods cannot load the menu (that game boots at battle start, straight into the
// map). The webview picks only the mods; game paths, module paths, and game arguments never come from it.
#[tauri::command]
async fn launch_match(
    app: tauri::AppHandle,
    profile: tauri::State<'_, instance::Profile>,
    mods: Option<Vec<mods::ModIdentity>>,
) -> Result<Option<u32>, String> {
    profile.ensure_game_allowed()?;
    let app_for_boot = app.clone();
    run_blocking(move || {
        if kyber_cli::is_shutting_down() {
            return Err("Application is closing.".to_string());
        }
        let _boot_guard = kyber_cli::lock_boot();
        if kyber_cli::is_shutting_down() {
            return Err("Application is closing.".to_string());
        }
        let mods = mods.unwrap_or_default();
        if !mods::can_load_menu(mods.iter().map(|entry| entry.name.as_str())) {
            return Ok(None);
        }
        if let Some(pid) = current_session_pid() {
            if kyber_cli::parked_with(&mods) {
                return Ok(Some(pid));
            }
            game_session::retire();
        }
        let epoch = kyber_cli::boot_epoch();
        let options = kyber_cli::StartGameOptions {
            raw_mods: mods::raw_mods_for(&mods)?,
            ..kyber_cli::StartGameOptions::default()
        };
        if kyber_cli::is_shutting_down() {
            return Err("Application is closing.".to_string());
        }
        let pid = kyber_cli::start(&options).map_err(|error| error.message)?;
        if kyber_cli::is_shutting_down() || kyber_cli::boot_epoch() != epoch {
            kyber_cli::stop();
            return Err("The Battlefront start was cancelled.".to_string());
        }
        kyber_cli::remember_parked_mods(&mods);
        begin_session(&app_for_boot, pid)?;
        resume_park();
        Ok(Some(pid))
    })
    .await
}

// Kills Battlefront. The main window then hears bf2-closed.
#[tauri::command]
async fn kill_game(app: tauri::AppHandle) -> Result<(), String> {
    run_blocking(move || {
        kill_session(&app);
        Ok(())
    })
    .await
}

// Starts the self-hosted conquest master server (host lobby Start).
#[tauri::command]
async fn start_master_server(
    app: tauri::AppHandle,
    config_json: String,
) -> Result<master_server::MasterServerInfo, String> {
    let app_for_start = app.clone();
    let mut info = run_blocking(move || master_server::start(&app_for_start, config_json)).await?;
    let dial = tls_proxy::dial_host(info.bind_host.as_deref().unwrap_or("127.0.0.1")).to_string();
    if let Some(pin) = info.cert_fingerprint.clone() {
        match tls_proxy::open(&dial, info.port, &pin).await {
            Ok(origin) => info.local_origin = origin,
            Err(error) => {
                master_server::stop(&app);
                return Err(error);
            }
        }
    } else {
        info.local_origin = tls_proxy::plain_http_origin(&dial, info.port);
    }
    master_server::publish_info(info.clone());
    Ok(info)
}

// Stops the master server started for this session.
#[tauri::command]
async fn stop_master_server(app: tauri::AppHandle) -> Result<(), String> {
    run_blocking(move || {
        master_server::stop(&app);
        Ok(())
    })
    .await
}

// Opens a loopback HTTP/WS tunnel that pins the remote certificate.
#[tauri::command]
async fn open_pinned_proxy(targets: Vec<tls_proxy::Endpoint>, fingerprint: String) -> Result<String, String> {
    tls_proxy::open_any(targets, &fingerprint).await
}

// Opens a loopback HTTP/WS tunnel to a host's master over EOS, pinning its certificate.
#[tauri::command]
async fn open_eos_proxy(peer: String, fingerprint: String) -> Result<String, String> {
    tls_proxy::open_eos(&peer, &fingerprint).await
}

// Reports whether this build can host or join over EOS.
#[tauri::command]
fn eos_status() -> eos::EosStatus {
    eos::status()
}

// Accepts EOS players into the running master on `port`; returns the host's EOS id.
#[tauri::command]
async fn eos_host_open(port: u16) -> Result<String, String> {
    eos::host_open(port).await
}

// Stops accepting EOS players.
#[tauri::command]
fn eos_host_close() {
    eos::host_close();
}

// Lists or updates the hosted campaign in the public lobby browser.
#[tauri::command]
async fn eos_listing_publish(listing: eos::Listing) -> Result<(), String> {
    eos::listing_publish(listing).await
}

// Takes the hosted campaign out of the public lobby browser.
#[tauri::command]
fn eos_listing_remove() {
    eos::listing_remove();
}

// Finds every campaign listed in the public lobby browser.
#[tauri::command]
async fn eos_listing_search() -> Result<Vec<eos::ListedCampaign>, String> {
    eos::listing_search().await
}

// Reports whether the master server child is still running.
#[tauri::command]
fn master_server_status() -> master_server::MasterServerStatus {
    master_server::status()
}

// Compares the running local host's build against what's on disk, so the UI can warn that a
// server-side fix needs a restart (leave campaign / reopen app) to take effect.
#[tauri::command]
async fn master_server_build_freshness(app: tauri::AppHandle) -> master_server::BuildFreshness {
    master_server::build_freshness(&app).await
}

// Runs blocking CLI work off the main thread so the window stays responsive.
async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

// Ties the game and its CLI together. Does not minimize or focus the game window.
#[cfg(windows)]
fn begin_session(app: &tauri::AppHandle, pid: u32) -> Result<(), String> {
    game_session::begin(app, pid)
}

// Non-Windows builds have no Battlefront window to track.
#[cfg(not(windows))]
fn begin_session(_app: &tauri::AppHandle, _pid: u32) -> Result<(), String> {
    Ok(())
}

// Returns the tracked Battlefront pid when alive.
#[cfg(windows)]
fn current_session_pid() -> Option<u32> {
    game_session::current_pid()
}

// Non-Windows builds have no tracked Battlefront pid.
#[cfg(not(windows))]
fn current_session_pid() -> Option<u32> {
    None
}

// Brings Battlefront forward once. Does not keep taking focus.
#[cfg(windows)]
fn present_game() {
    bf2_window::present();
}

// Non-Windows builds have no game window to raise.
#[cfg(not(windows))]
fn present_game() {}

// Minimizes Battlefront once. Does not keep minimizing it.
#[cfg(windows)]
fn resume_park() {
    bf2_window::resume_park();
}

// Non-Windows builds have nothing parked.
#[cfg(not(windows))]
fn resume_park() {}

// Kills the running session, if any.
#[cfg(windows)]
fn kill_session(app: &tauri::AppHandle) {
    game_session::kill(app);
}

// Non-Windows builds only have the CLI to stop.
#[cfg(not(windows))]
fn kill_session(_app: &tauri::AppHandle) {
    kyber_cli::stop();
}

// Quitting cancels any pending boot and kills Battlefront and kyber_cli with us.
fn shutdown_session() {
    kyber_cli::request_shutdown();
    master_server::shutdown();
    eos::shutdown();
    #[cfg(windows)]
    game_session::shutdown();
}

// Starts the shell, checks the built CLI once, and ties the game's lifetime to the main window.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let profile = instance::Profile::from_env().expect("invalid test instance settings");
    let owns_nxm_scheme = profile.owns_nxm_scheme();
    let mut context = tauri::generate_context!();
    profile.apply(context.config_mut());
    let app = tauri::Builder::default()
        // Single-instance first: starting the app again focuses the running one.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .manage(profile)
        .manage(direct_reach::Reach::default())
        .setup(move |app| {
            if let Ok(dir) = app.path().app_local_data_dir() {
                app_log::init(&dir.join("logs"));
            }
            // Tauri reports a verbatim `\\?\` path; kyber_cli refuses those, so every module gets the plain form.
            let resources = app.path().resource_dir().ok().map(|dir| plain_path::plain(&dir));
            app_log::info(
                "app",
                &format!(
                    "start {} {} (resources {:?})",
                    env!("CARGO_PKG_VERSION"),
                    if cfg!(debug_assertions) { "debug" } else { "release" },
                    resources
                ),
            );
            // The window starts hidden and the page shows it after its first paint; this shows it anyway if that never happens.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(6));
                if let Some(window) = handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                }
            });
            mods::set_resource_dir(resources.clone());
            if let Ok(data) = app.path().app_local_data_dir() {
                let ours = plain_path::plain(&data.join("mods"));
                mods::set_mods_dir(ours.clone());
                let cleared = mods::nexus_download::remove_partial_downloads(&ours);
                if cleared > 0 {
                    app_log::info("mods", &format!("removed {cleared} partial download(s) a crash left behind"));
                }
                // Moves mods this app downloaded into Kyber's shared folder (before it had its own) into ours, once.
                if let Some(kyber) = mods::kyber_mods_dir() {
                    match mods::migrate::move_downloads_from_kyber(&kyber, &ours) {
                        Ok(Some(report)) => app_log::info(
                            "mods",
                            &format!("moved {} downloaded file(s) from Kyber's folder ({} already gone)", report.moved, report.missing),
                        ),
                        Ok(None) => {}
                        Err(error) => app_log::error("mods", &format!("moving downloads from Kyber's folder failed: {error}")),
                    }
                }
            }
            eos::set_resource_dir(resources.clone());
            kyber_cli::set_resource_dir(resources);
            // Signs in to EOS in the background so the Lobbies tab and hosting do not wait for it later.
            tauri::async_runtime::spawn(async {
                match eos::warm_up().await {
                    Ok(()) => app_log::info("eos", "started; signing in"),
                    Err(reason) => app_log::info("eos", &format!("not started: {reason}")),
                }
            });
            // After the resource folder is known: finds the bundled CLI and installs the bundled Kyber.dll.
            let setup = kyber_cli::load_setup();
            if setup.ok {
                app_log::info("kyber", "setup ok: CLI found and bundled Kyber.dll installed");
            } else {
                app_log::error("kyber", &format!("setup failed: {:?} {}", setup.code, setup.message.as_deref().unwrap_or("")));
            }
            app.manage(setup);
            // Mod Manager Download is not supported: hand back the nxm:// handler an earlier version took.
            // A test instance leaves it to the normal app.
            if owns_nxm_scheme {
                mods::nxm::release_scheme();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            kyber_setup,
            kyber_get_token,
            kyber_cancel_sign_in,
            kyber_identity,
            app_profile,
            battlefront_in_front,
            display::display_refresh_rate,
            app_log,
            kyber_join_server,
            kyber_present_game,
            show_main_window,
            launch_match,
            kill_game,
            start_master_server,
            stop_master_server,
            open_pinned_proxy,
            open_eos_proxy,
            direct_reach::direct_reach_open,
            direct_reach::direct_reach_close,
            direct_reach::direct_reach_probe,
            eos_status,
            eos_host_open,
            eos_host_close,
            eos_listing_publish,
            eos_listing_remove,
            eos_listing_search,
            master_server_status,
            master_server_build_freshness,
            saves::local_save_folder,
            saves::local_saves_sweep,
            host_auth::host_claim_local,
            host_auth::host_claim_remote,
            host_secrets::seat_credentials_store,
            host_secrets::seat_credentials_load,
            galaxies::user_galaxies_list,
            galaxies::user_galaxies_save,
            galaxies::user_galaxies_delete,
            mods::library::mods_list,
            mods::library::mods_dir,
            mods::library::mods_remove,
            mods::library::mods_import,
            mods::library::mods_pick_import,
            mods::catalogs::catalogs_load,
            mods::catalogs::catalogs_save,
            mods::library_meta::library_meta_load,
            mods::library_meta::library_meta_save,
            mods::nexus_auth::nexus_status,
            mods::nexus_auth::nexus_set_api_key,
            mods::nexus_auth::nexus_sign_in,
            mods::nexus_session::nexus_session_checking,
            mods::nexus_auth::nexus_sign_out,
            mods::nexus_browser::nexus_browser_open,
            mods::nexus_browser::nexus_browser_history,
            mods::nexus_api::nexus_search,
            mods::nexus_api::nexus_mod,
            mods::nexus_api::nexus_resolve_link,
            mods::nexus_api::nexus_categories,
        ])
        .on_window_event(|window, event| match (window.label(), event) {
            // Cancel any pending boot right when closing begins, then tear down on destroy.
            ("main", WindowEvent::CloseRequested { .. }) => {
                shutdown_session();
            }
            ("main", WindowEvent::Destroyed) => {
                shutdown_session();
                window.app_handle().exit(0);
            }
            _ => {}
        })
        .build(context)
        .expect("error while building tauri application");
    app.run(|_app, event| {
        if let RunEvent::Exit = event {
            shutdown_session();
        }
    });
}
