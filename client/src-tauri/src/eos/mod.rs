//! Epic Online Services relay hosting: players reach a host's gc-master through EOS P2P, relay only.
//!
//! The host's app accepts streams and bridges each to gc-master on loopback. A joiner's app dials the
//! host's EOS id and runs the pinned TLS proxy over the stream. See `designs/self-hosting.md`.

pub mod bridge;
mod clock;
mod credentials;
#[cfg(debug_assertions)]
pub mod fault;
#[cfg(windows)]
mod ffi;
pub mod frame;
#[cfg(all(windows, debug_assertions))]
mod imports;
pub mod listing;
#[cfg(windows)]
mod lobby;
pub mod router;
#[cfg(debug_assertions)]
pub mod slot;
#[cfg(windows)]
mod worker;

pub use clock::check as check_clock;
pub use listing::{ListedCampaign, Listing};

use std::path::PathBuf;
use std::sync::OnceLock;
#[cfg(windows)]
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tokio::io::DuplexStream;

/// The SDK's Windows DLL, shipped next to the app or in its `eos` resource folder.
const DLL_NAME: &str = "EOSSDK-Win64-Shipping.dll";

static RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();
/// Debug builds: the Device ID slot this process signs in with; unset uses the Windows user's own Device ID.
#[cfg(debug_assertions)]
static DEVICE_SLOT: OnceLock<slot::Name> = OnceLock::new();
/// Debug builds: a fault live tests switch on, so this process plays a PC whose network or clock is off.
#[cfg(debug_assertions)]
static FAULT: OnceLock<fault::Kind> = OnceLock::new();
#[cfg(windows)]
static COMMANDS: Mutex<Option<std::sync::mpsc::Sender<worker::Command>>> = Mutex::new(None);
#[cfg(windows)]
static START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Whether this build can host or join over EOS, and why not.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EosStatus {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Remembers the app's resource folder, where installers put the EOS DLL.
pub fn set_resource_dir(dir: Option<PathBuf>) {
    if let Some(dir) = dir {
        let _ = RESOURCE_DIR.set(dir);
    }
}

/// Debug builds: signs this process in with its own Device ID in `slot`, a separate EOS player; set before EOS starts.
#[cfg(debug_assertions)]
pub fn set_device_slot(slot: slot::Name) {
    let _ = DEVICE_SLOT.set(slot);
}

/// Debug builds: switches on fault `kind` for this process's EOS; set before EOS starts.
///
/// A clock fault takes hold at once, as on a PC whose clock is wrong from the start; it is applied again when EOS
/// starts, so the SDK DLL loaded then reads the same wrong clock.
#[cfg(debug_assertions)]
pub fn set_fault(kind: fault::Kind) -> Result<(), String> {
    let _ = FAULT.set(kind);
    #[cfg(windows)]
    if let fault::Kind::ClockShift(_) = kind {
        fault::inject(DLL_NAME, kind)?;
    }
    Ok(())
}

/// Reports whether EOS can run, without starting it.
pub fn status() -> EosStatus {
    match prerequisites() {
        Ok(_) => EosStatus { available: true, reason: None },
        Err(reason) => EosStatus { available: false, reason: Some(reason) },
    }
}

/// The credentials and DLL EOS needs, or why this build lacks them.
fn prerequisites() -> Result<(credentials::Credentials, PathBuf), String> {
    let credentials = credentials::embedded()
        .ok_or_else(|| "This build has no EOS credentials. Use Direct, or build with the EOS values in .env.".to_string())?;
    let dll = dll_path().ok_or_else(|| format!("{DLL_NAME} is missing. Use Direct, or reinstall the app."))?;
    Ok((credentials, dll))
}

/// The first EOS DLL found: the resource folder, next to the executable, then (debug) the SDK.
fn dll_path() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(dir) = RESOURCE_DIR.get() {
        candidates.push(dir.join("eos").join(DLL_NAME));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from)) {
        candidates.push(dir.join(DLL_NAME));
    }
    if cfg!(debug_assertions)
        && let Some(dev) = option_env!("GC_EOS_DEV_DLL")
    {
        candidates.push(PathBuf::from(dev));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Accepts EOS streams to gc-master on `port`; returns this player's EOS id for the join code.
///
/// Errors when this PC's clock is too far off for EOS to carry data (see `clock`).
pub async fn host_open(port: u16) -> Result<String, String> {
    #[cfg(windows)]
    {
        clock::check().await?;
        let (reply, answer) = tokio::sync::oneshot::channel();
        send(worker::Command::HostOpen { port, reply }).await?;
        answer.await.map_err(|_| "EOS stopped".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = port;
        Err(unsupported())
    }
}

/// Stops accepting EOS streams; a no-op when EOS never started.
pub fn host_close() {
    #[cfg(windows)]
    if let Some(commands) = lock().as_ref() {
        let _ = commands.send(worker::Command::HostClose);
    }
}

/// Opens a stream to the host with EOS id `peer`, as an in-memory socket.
pub async fn dial(peer: &str) -> Result<DuplexStream, String> {
    #[cfg(windows)]
    {
        if !is_product_user_id(peer) {
            return Err("The join code's host id is not a valid EOS id".into());
        }
        let (reply, answer) = tokio::sync::oneshot::channel();
        send(worker::Command::Dial { peer: peer.to_owned(), reply }).await?;
        let ends = answer.await.map_err(|_| "EOS stopped".to_string())??;
        Ok(bridge::pipe(ends))
    }
    #[cfg(not(windows))]
    {
        let _ = peer;
        Err(unsupported())
    }
}

/// Lists the hosted campaign in the public browser, or updates its listing; resolves once EOS holds it.
pub async fn listing_publish(listing: Listing) -> Result<(), String> {
    #[cfg(windows)]
    {
        let (reply, answer) = tokio::sync::oneshot::channel();
        send(worker::Command::ListingPublish { listing, reply }).await?;
        answer.await.map_err(|_| "EOS stopped".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = listing;
        Err(unsupported())
    }
}

/// Takes the hosted campaign out of the public browser; a no-op when EOS never started.
pub fn listing_remove() {
    #[cfg(windows)]
    if let Some(commands) = lock().as_ref() {
        let _ = commands.send(worker::Command::ListingRemove);
    }
}

/// Every campaign listed in the public browser.
pub async fn listing_search() -> Result<Vec<ListedCampaign>, String> {
    #[cfg(windows)]
    {
        let (reply, answer) = tokio::sync::oneshot::channel();
        send(worker::Command::ListingSearch { reply }).await?;
        answer.await.map_err(|_| "EOS stopped".to_string())?
    }
    #[cfg(not(windows))]
    {
        Err(unsupported())
    }
}

/// Starts the EOS thread and signs in ahead of use; a build without EOS returns why.
pub async fn warm_up() -> Result<(), String> {
    #[cfg(windows)]
    {
        send(worker::Command::SignIn).await
    }
    #[cfg(not(windows))]
    {
        Err(unsupported())
    }
}

/// Releases the SDK when the app exits.
pub fn shutdown() {
    #[cfg(windows)]
    if let Some(commands) = lock().take() {
        let _ = commands.send(worker::Command::Shutdown);
    }
}

/// True for a 32-character hex product user id.
pub fn is_product_user_id(text: &str) -> bool {
    text.len() == 32 && text.chars().all(|c| c.is_ascii_hexdigit())
}

/// Sends a command, starting the EOS thread on first use without holding the std mutex across startup.
#[cfg(windows)]
async fn send(command: worker::Command) -> Result<(), String> {
    let existing = lock().clone();
    if let Some(commands) = existing {
        if commands.send(command).is_ok() {
            return Ok(());
        }
        *lock() = None;
        return Err("EOS stopped; try again".into());
    }
    let _starting = START_LOCK.lock().await;
    if lock().is_none() {
        let (credentials, dll) = prerequisites()?;
        let api = ffi::Api::load(&dll)?;
        #[cfg(debug_assertions)]
        if let Some(slot) = DEVICE_SLOT.get() {
            slot::redirect(DLL_NAME, slot)?;
        }
        #[cfg(debug_assertions)]
        if let Some(&kind) = FAULT.get() {
            fault::inject(DLL_NAME, kind)?;
        }
        let spawned = worker::spawn_async(api, credentials, tokio::runtime::Handle::current()).await?;
        *lock() = Some(spawned);
    }
    let mut guard = lock();
    let sent = guard.as_ref().is_some_and(|commands| commands.send(command).is_ok());
    if !sent {
        *guard = None;
        return Err("EOS stopped; try again".into());
    }
    Ok(())
}

/// Locks the command channel, recovering from a poisoned lock.
#[cfg(windows)]
fn lock() -> MutexGuard<'static, Option<std::sync::mpsc::Sender<worker::Command>>> {
    COMMANDS.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// The error for platforms without the Windows EOS DLL.
#[cfg(not(windows))]
fn unsupported() -> String {
    "EOS hosting needs the Windows app".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Signs in to Epic with this machine's Device ID and starts hosting; needs the SDK and `.env`.
    #[cfg(windows)]
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "talks to Epic; run with --ignored"]
    async fn signs_in_and_hosts_against_epic() {
        let id = tokio::time::timeout(std::time::Duration::from_secs(30), host_open(9))
            .await
            .expect("EOS answered in time")
            .expect("signed in");
        assert!(is_product_user_id(&id), "got {id}");
        let listing = Listing {
            name: "EOS self-test".into(),
            faction_a: "Rebel Alliance".into(),
            faction_b: "Galactic Empire".into(),
            planets: 20,
            players: 1,
            max_players: 8,
            started_at: 1_795_000_000,
            in_progress: false,
            password: true,
            match_id: "selftest01".into(),
            fingerprint: "ab".repeat(32),
        };
        let wait = std::time::Duration::from_secs(30);
        tokio::time::timeout(wait, listing_publish(listing.clone())).await.expect("published in time").expect("published");
        let mut found = Vec::new();
        for _ in 0..10 {
            found = tokio::time::timeout(wait, listing_search()).await.expect("searched in time").expect("searched");
            if found.iter().any(|campaign| campaign.host == id) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        let own = found.iter().find(|campaign| campaign.host == id && campaign.listing.match_id == "selftest01");
        assert_eq!(own.map(|campaign| &campaign.listing), Some(&listing), "found {found:?}");
        host_close();
        shutdown();
    }

    #[test]
    fn product_user_ids_are_32_hex_characters() {
        assert!(is_product_user_id("0002a1b2c3d4e5f60718293a4b5c6d7e"));
        assert!(!is_product_user_id("0002a1b2"));
        assert!(!is_product_user_id("0002a1b2c3d4e5f60718293a4b5c6d7z"));
    }
}
