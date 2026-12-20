//! Direct hosting reach: opens the master's port on the home router (an IPv6 pinhole, UPnP-IGD for IPv4)
//! and lists the addresses players can dial.

mod addresses;
mod pinhole;
mod upnp;

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::async_runtime::{self, JoinHandle};
use tauri::{AppHandle, Manager, State};

use pinhole::Pinhole;
use upnp::Mapping;

/// Lease asked of the router. If the app dies without closing, the router drops the opening after this.
const LEASE: Duration = Duration::from_secs(3600);

/// How often leases are renewed: a third of the lease leaves two more tries before one lapses.
const RENEW_EVERY: Duration = Duration::from_secs(1200);

/// Longest app exit waits for the router to remove its port mapping and pinhole.
const CLOSE_ON_EXIT_WITHIN: Duration = Duration::from_secs(2);

/// What this PC can offer players, found without opening anything: shown in campaign settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    /// The stable global IPv6 address, if any.
    ipv6: Option<String>,
    /// The router's public IPv4 address, if it has one and answers UPnP.
    ipv4: Option<String>,
    /// Why there is no IPv4 address: `noIpv4`, `noRouter` or `shared`.
    ipv4_problem: Option<&'static str>,
}

/// Finds this PC's addresses without changing the router.
pub async fn probe() -> Probe {
    let ipv6 = addresses::ipv6_host().map(|host| host.address().to_string());
    match upnp::find().await {
        Ok(found) => Probe { ipv6, ipv4: Some(found.external().to_string()), ipv4_problem: None },
        Err(problem) => Probe {
            ipv6,
            ipv4: None,
            ipv4_problem: Some(match problem {
                upnp::Problem::NoIpv4 => "noIpv4",
                upnp::Problem::NoRouter => "noRouter",
                upnp::Problem::Shared => "shared",
            }),
        },
    }
}

/// What opening found: the addresses for the join code, best first, and what did not work.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Opened {
    addresses: Vec<String>,
    notes: Vec<String>,
}

/// The router openings held for the running master, renewed until closed.
#[derive(Debug, Default)]
pub struct Reach {
    held: Mutex<Option<Held>>,
}

/// Openings and the task that renews them.
#[derive(Debug)]
struct Held {
    openings: Openings,
    renewal: JoinHandle<()>,
}

/// What the router opened.
#[derive(Debug, Clone, Default)]
struct Openings {
    ipv6: Option<Pinhole>,
    ipv4: Option<Mapping>,
}

impl Openings {
    /// Renews every lease.
    async fn renew(&self) {
        if let Some(pinhole) = &self.ipv6 {
            let _ = pinhole.renew(LEASE).await;
        }
        if let Some(mapping) = &self.ipv4 {
            let _ = mapping.renew(LEASE).await;
        }
    }

    /// Closes every opening.
    async fn remove(&self) {
        if let Some(pinhole) = &self.ipv6 {
            pinhole.remove().await;
        }
        if let Some(mapping) = &self.ipv4 {
            mapping.remove().await;
        }
    }
}

impl Reach {
    /// Opens TCP `port` for players over IPv6 and IPv4, replacing any earlier openings.
    pub async fn open(&self, port: u16) -> Opened {
        self.close().await;
        let mut opened = Opened::default();
        let mut openings = Openings::default();
        let (ipv6, ipv4) = tokio::join!(open_ipv6(port), upnp::map(port, LEASE));
        match ipv6 {
            Ipv6Reach::Opened(host, pinhole) => {
                opened.addresses.push(format!("[{host}]:{port}"));
                openings.ipv6 = Some(pinhole);
            }
            Ipv6Reach::Unopened(host, reason) => {
                opened.addresses.push(format!("[{host}]:{port}"));
                opened.notes.push(format!("IPv6 address found, but the router's firewall may block it. {reason}"));
            }
            Ipv6Reach::None => opened.notes.push("This PC has no public IPv6 address.".to_owned()),
        }
        match ipv4 {
            Ok(mapping) => {
                opened.addresses.push(mapping.address());
                openings.ipv4 = Some(mapping);
            }
            Err(reason) => opened.notes.push(reason),
        }
        let renewing = openings.clone();
        let renewal = async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(RENEW_EVERY).await;
                renewing.renew().await;
            }
        });
        *self.lock() = Some(Held { openings, renewal });
        opened
    }

    /// Stops renewing and closes every opening.
    pub async fn close(&self) {
        let held = self.lock().take();
        if let Some(held) = held {
            held.renewal.abort();
            held.openings.remove().await;
        }
    }

    /// The held openings, surviving a panicked holder.
    fn lock(&self) -> MutexGuard<'_, Option<Held>> {
        self.held.lock().unwrap_or_else(|poison| poison.into_inner())
    }
}

/// How far IPv6 got.
enum Ipv6Reach {
    /// A global address with a pinhole on the router.
    Opened(std::net::Ipv6Addr, Pinhole),
    /// A global address the router did not open, and why.
    Unopened(std::net::Ipv6Addr, String),
    /// No global IPv6 address.
    None,
}

/// Finds this PC's stable global IPv6 address and asks the router to let players reach `port` on it.
async fn open_ipv6(port: u16) -> Ipv6Reach {
    let Some(host) = addresses::ipv6_host() else { return Ipv6Reach::None };
    match pinhole::open(host, port, LEASE).await {
        Ok(pinhole) => Ipv6Reach::Opened(host.address(), pinhole),
        Err(reason) => Ipv6Reach::Unopened(host.address(), reason),
    }
}

/// Closes the openings in the background; used when the master stops.
pub fn close_later(app: &AppHandle) {
    let app = app.clone();
    async_runtime::spawn(async move {
        if let Some(reach) = app.try_state::<Reach>() {
            reach.close().await;
        }
    });
}

/// Closes any open router mappings synchronously with a short timeout; used when the app exits.
pub fn close_now(app: &AppHandle) {
    let Some(reach) = app.try_state::<Reach>() else { return };
    let Some(held) = reach.lock().take() else { return };
    held.renewal.abort();
    let remove = async move {
        let _ = tokio::time::timeout(CLOSE_ON_EXIT_WITHIN, held.openings.remove()).await;
    };
    if tokio::runtime::Handle::try_current().is_ok() {
        let _ = std::thread::spawn(move || async_runtime::block_on(remove)).join();
    } else {
        async_runtime::block_on(remove);
    }
}

/// Opens the router for players on `port` and returns the addresses for the join code.
#[tauri::command]
pub async fn direct_reach_open(port: u16, reach: State<'_, Reach>) -> Result<Opened, String> {
    Ok(reach.open(port).await)
}

/// Lists this PC's addresses for campaign settings without changing the router.
#[tauri::command]
pub async fn direct_reach_probe() -> Result<Probe, String> {
    Ok(probe().await)
}

/// Closes the router openings.
#[tauri::command]
pub async fn direct_reach_close(reach: State<'_, Reach>) -> Result<(), String> {
    reach.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opens and closes a real router opening; run by hand with `--ignored` on a home network.
    #[tokio::test]
    #[ignore = "changes the home router's port and firewall settings"]
    async fn live_router_opens_and_closes() {
        let reach = Reach::default();
        let opened = reach.open(47_653).await;
        println!("{opened:#?}");
        reach.close().await;
        assert!(!opened.addresses.is_empty() || !opened.notes.is_empty());
    }
}
