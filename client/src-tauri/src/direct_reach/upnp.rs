//! IPv4 port mapping on the home router over UPnP-IGD.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use igd_next::aio::tokio::{search_gateway, Tokio};
use igd_next::aio::Gateway;
use igd_next::{PortMappingProtocol, SearchOptions};

use super::addresses::{ipv4_source, is_public_v4};

/// How long the router search waits for an answer; routers that answer do so within a second or two.
const SEARCH_WITHIN: Duration = Duration::from_secs(4);

/// The label the router shows next to the mapping.
const DESCRIPTION: &str = "Galactic Conquest";

/// A TCP port the router forwards from its public IPv4 address to this PC.
#[derive(Debug, Clone)]
pub struct Mapping {
    gateway: Gateway<Tokio>,
    local: SocketAddr,
    external: Ipv4Addr,
}

impl Mapping {
    /// The `address:port` players dial.
    pub fn address(&self) -> String {
        format!("{}:{}", self.external, self.local.port())
    }

    /// Extends the lease by `lease`.
    ///
    /// # Errors
    /// When the router refuses or does not answer.
    pub async fn renew(&self, lease: Duration) -> Result<(), String> {
        add(&self.gateway, self.local, lease).await
    }

    /// Removes the mapping; a failure is left for the lease to end.
    pub async fn remove(&self) {
        let _ = self.gateway.remove_port(PortMappingProtocol::TCP, self.local.port()).await;
    }
}

/// Why IPv4 players cannot be let in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// This PC has no IPv4 connection.
    NoIpv4,
    /// No router answered over UPnP.
    NoRouter,
    /// The router has no public IPv4 address; the provider shares one.
    Shared,
}

impl Problem {
    /// The sentence the host reads.
    pub fn message(self) -> &'static str {
        match self {
            Self::NoIpv4 => "This PC has no IPv4 connection.",
            Self::NoRouter => "The router did not answer a UPnP request. UPnP may be turned off in its settings.",
            Self::Shared => "The router has no public IPv4 address (the provider shares one), so IPv4 players cannot reach this PC.",
        }
    }
}

/// The router and its public IPv4 address, found without changing anything on it.
#[derive(Debug, Clone)]
pub struct Found {
    gateway: Gateway<Tokio>,
    local: Ipv4Addr,
    external: Ipv4Addr,
}

impl Found {
    /// The router's public IPv4 address.
    pub fn external(&self) -> Ipv4Addr {
        self.external
    }
}

/// Finds the router and checks that it has a public IPv4 address; asks only read-only questions.
///
/// # Errors
/// Without IPv4, when no router answers, or when the router has no public IPv4 address.
pub async fn find() -> Result<Found, Problem> {
    let local = ipv4_source().ok_or(Problem::NoIpv4)?;
    let mut options = SearchOptions::default();
    // Search from the routed adapter: the default bind can leave on another adapter and never hear back.
    options.bind_addr = SocketAddr::new(IpAddr::V4(local), 0);
    options.timeout = Some(SEARCH_WITHIN);
    let gateway = search_gateway(options).await.map_err(|_| Problem::NoRouter)?;
    match gateway.get_external_ip().await {
        Ok(IpAddr::V4(external)) if is_public_v4(external) => Ok(Found { gateway, local, external }),
        Ok(IpAddr::V4(_)) => Err(Problem::Shared),
        Ok(IpAddr::V6(_)) | Err(_) => Err(Problem::NoRouter),
    }
}

/// Forwards TCP `port` on the router's public IPv4 address to this PC for `lease`.
///
/// # Errors
/// When the router cannot be used (see [`find`]) or refuses the mapping.
pub async fn map(port: u16, lease: Duration) -> Result<Mapping, String> {
    let found = find().await.map_err(|problem| problem.message().to_owned())?;
    let local = SocketAddr::new(IpAddr::V4(found.local), port);
    add(&found.gateway, local, lease).await?;
    Ok(Mapping { gateway: found.gateway, local, external: found.external })
}

/// Adds or refreshes the mapping for `local`.
async fn add(gateway: &Gateway<Tokio>, local: SocketAddr, lease: Duration) -> Result<(), String> {
    let seconds = u32::try_from(lease.as_secs()).unwrap_or(u32::MAX);
    gateway
        .add_port(PortMappingProtocol::TCP, local.port(), local, seconds, DESCRIPTION)
        .await
        .map_err(|error| format!("The router refused to open IPv4 port {}: {error}", local.port()))
}
