//! Headless entry points for the battle rig (`examples/battle_rig.rs`): the shell's real park, join, leave,
//! battle-host, pinned-proxy and EOS relay code, without a window, so a test can stand in for one PC.
use std::path::Path;

#[cfg(windows)]
mod hand_off;
#[cfg(windows)]
pub use hand_off::HandOffReport;

pub use crate::eos::{ListedCampaign, Listing};
pub use crate::kyber_cli::ShellHost;
pub use crate::mods::ModIdentity;

/// Whether the rig sets up Kyber: a rig that only tests EOS leaves the game and Kyber.dll alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kyber {
    Install,
    Skip,
}

/// Logs to `log_dir/app.log`, installs the TLS provider, and (with `Kyber::Install`) installs our Kyber.dll as boot does.
pub fn setup(log_dir: &Path, kyber: Kyber) -> Result<(), String> {
    crate::app_log::init(log_dir);
    let _ = rustls::crypto::ring::default_provider().install_default();
    if kyber == Kyber::Skip {
        return Ok(());
    }
    let setup = crate::kyber_cli::load_setup();
    if setup.ok {
        return Ok(());
    }
    Err(format!("Kyber setup failed: {}", setup.message.unwrap_or_default()))
}

/// Signs in to EA and Kyber like boot does and returns the persona.
pub fn sign_in() -> Result<String, String> {
    let identity = crate::kyber_cli::ensure_auth().map_err(|error| error.message)?;
    Ok(identity.persona_name.unwrap_or_default())
}

/// Starts a parked Battlefront with `mods`, as the map's pre-warm does; returns the game pid.
pub fn park(mods: &[ModIdentity]) -> Result<u32, String> {
    // GC_PARK_ANYWAY=1 parks them anyway, to retry a menu boot of mods known to crash it.
    let anyway = std::env::var("GC_PARK_ANYWAY").is_ok_and(|value| value == "1");
    if !anyway && !crate::mods::can_load_menu(mods.iter().map(|entry| entry.name.as_str())) {
        return Err("These mods cannot load the menu, so the app would not park a game.".to_string());
    }
    let _boot_guard = crate::kyber_cli::lock_boot();
    let options = crate::kyber_cli::StartGameOptions {
        raw_mods: crate::mods::raw_mods_for(mods)?,
        ..crate::kyber_cli::StartGameOptions::default()
    };
    let pid = crate::kyber_cli::start(&options).map_err(|error| error.message)?;
    crate::kyber_cli::remember_parked_mods(mods);
    Ok(pid)
}

/// Joins Kyber server `server_id` as `kyber_join_server` does; returns the pid when a new game had to start.
pub fn join(server_id: &str, password: &str, mods: &[ModIdentity]) -> Result<Option<u32>, String> {
    crate::kyber_cli::join_match(server_id, password, mods, |_| Ok(())).map_err(|error| error.message)
}

/// Leaves the battle as the map does when a battle ends or the player leaves it.
pub fn leave() -> Result<(), String> {
    crate::kyber_cli::leave_battle()
}

/// Runs the app's after-battle hand-off on Battlefront `pid` against stand-in windows; reports where the foreground went.
#[cfg(windows)]
pub fn check_hand_off(pid: u32) -> Result<HandOffReport, String> {
    hand_off::check(pid)
}

/// Runs one console line on this rig's running Battlefront, through Kyber's RunCommand.
pub fn console(line: &str) -> Result<(), String> {
    crate::kyber_cli::run_console(line)
}

/// Stages the plugin and starts the battle shell gc-master calls; returns it with the plugin folder it accepts.
pub fn host_shell(on_game: impl Fn(u32) -> Result<(), String> + Send + Sync + 'static) -> Result<(ShellHost, String), String> {
    let plugin_dir = crate::kyber_cli::ensure_local_plugin()?;
    let shell = ShellHost::spawn(Path::new(&plugin_dir), crate::instance::Profile::Main, on_game)?;
    Ok((shell, plugin_dir))
}

/// Opens the pinned TLS proxy to the first answering `(host, port)` and returns its loopback origin.
pub async fn open_proxy(targets: &[(String, u16)], fingerprint: &str) -> Result<String, String> {
    let endpoints = targets.iter().map(|(host, port)| crate::tls_proxy::Endpoint::new(host, *port)).collect();
    crate::tls_proxy::open_any(endpoints, fingerprint).await
}

/// Opens the pinned proxy the host's own map uses for a master bound to `bind_host:port`.
pub async fn open_host_proxy(bind_host: &str, port: u16, fingerprint: &str) -> Result<String, String> {
    crate::tls_proxy::open(crate::tls_proxy::dial_host(bind_host), port, fingerprint).await
}

/// Debug builds: signs EOS in with its own Device ID in slot `name`, so this rig is its own EOS player.
#[cfg(debug_assertions)]
pub fn use_eos_slot(name: &str) -> Result<(), String> {
    crate::eos::set_device_slot(crate::eos::slot::Name::try_from(name)?);
    Ok(())
}

/// Debug builds: switches on EOS fault `name` (see `eos::fault`), so this rig plays a PC whose network or clock is off.
#[cfg(debug_assertions)]
pub fn use_eos_fault(name: &str) -> Result<(), String> {
    crate::eos::set_fault(crate::eos::fault::Kind::try_from(name)?)
}

/// Accepts EOS streams to the gc-master on loopback `port` as the app's host does; returns this rig's EOS id.
pub async fn eos_host(port: u16) -> Result<String, String> {
    crate::eos::host_open(port).await
}

/// Stops accepting EOS streams, as the host does when its campaign ends.
pub fn eos_close() {
    crate::eos::host_close();
}

/// Opens the pinned proxy to the gc-master behind EOS host `peer`, as an `eos:` join does; returns its loopback origin.
pub async fn eos_proxy(peer: &str, fingerprint: &str) -> Result<String, String> {
    crate::tls_proxy::open_eos(peer, fingerprint).await
}

/// Lists the campaign in the public EOS browser.
pub async fn eos_publish(listing: Listing) -> Result<(), String> {
    crate::eos::listing_publish(listing).await
}

/// Takes the campaign out of the public EOS browser.
pub fn eos_unpublish() {
    crate::eos::listing_remove();
}

/// Every campaign in the public EOS browser.
pub async fn eos_search() -> Result<Vec<ListedCampaign>, String> {
    crate::eos::listing_search().await
}

/// Releases the EOS SDK, as the app does on exit.
pub fn eos_shutdown() {
    crate::eos::shutdown();
}

/// Stops the kyber_cli this process started and its game.
pub fn stop_games() {
    crate::kyber_cli::stop();
}
