//! This PC's own addresses: the IPv4 address its default route uses, and a stable global IPv6 address.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};

/// A documentation address (TEST-NET-1). Asking the OS how it would reach it names the default route's
/// source without sending a packet anywhere.
const ROUTE_PROBE_V4: &str = "192.0.2.1:9";

/// The IPv6 documentation prefix, for the same no-traffic route lookup.
const ROUTE_PROBE_V6: &str = "[2001:db8::1]:9";

/// A global IPv6 address of this PC and the interface it lives on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv6Host {
    address: Ipv6Addr,
    scope: u32,
}

impl Ipv6Host {
    /// The address players dial.
    pub fn address(&self) -> Ipv6Addr {
        self.address
    }

    /// The interface index, which link-local router discovery needs.
    pub fn scope(&self) -> u32 {
        self.scope
    }
}

/// The LAN IPv4 address the default route uses, or `None` without IPv4.
pub fn ipv4_source() -> Option<Ipv4Addr> {
    match route_source("0.0.0.0:0", ROUTE_PROBE_V4)? {
        IpAddr::V4(address) => Some(address),
        IpAddr::V6(_) => None,
    }
}

/// True for an address the open internet can reach: not private, shared (CGNAT), loopback, link-local or reserved.
pub fn is_public_v4(address: Ipv4Addr) -> bool {
    let [a, b, ..] = address.octets();
    let shared = a == 100 && (64..128).contains(&b);
    let reserved = a == 0 || a >= 240;
    !(address.is_private()
        || address.is_loopback()
        || address.is_link_local()
        || address.is_documentation()
        || address.is_broadcast()
        || address.is_multicast()
        || shared
        || reserved)
}

/// True for a global unicast IPv6 address (2000::/3).
pub fn is_global_v6(address: Ipv6Addr) -> bool {
    (address.segments()[0] & 0xe000) == 0x2000 && !is_documentation_v6(address)
}

/// True inside 2001:db8::/32, which never appears on the internet.
fn is_documentation_v6(address: Ipv6Addr) -> bool {
    let [first, second, ..] = address.segments();
    first == 0x2001 && second == 0x0db8
}

/// The global IPv6 address players should dial: a stable one on the default route's interface, or `None`.
pub fn ipv6_host() -> Option<Ipv6Host> {
    let IpAddr::V6(routed) = route_source("[::]:0", ROUTE_PROBE_V6)? else { return None };
    if !is_global_v6(routed) {
        return None;
    }
    platform::stable_sibling(routed)
}

/// The local address the OS picks to reach `target`; a UDP connect sends nothing.
fn route_source(bind: &str, target: &str) -> Option<IpAddr> {
    let socket = UdpSocket::bind(bind).ok()?;
    socket.connect(target).ok()?;
    socket.local_addr().ok().map(|address: SocketAddr| address.ip())
}

#[cfg(windows)]
mod platform {
    //! Windows adapter listing: picks the stable address next to the temporary one Windows routes with.

    use std::net::Ipv6Addr;

    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_SUCCESS};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
        IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::Networking::WinSock::{
        IpDadStatePreferred, IpSuffixOriginRandom, AF_INET6, SOCKADDR_IN6,
    };

    use super::{is_global_v6, Ipv6Host};

    /// Starting buffer for the adapter list; Microsoft suggests 15 KB so most calls succeed first time.
    const FIRST_BUFFER_BYTES: u32 = 15 * 1024;

    /// One IPv6 unicast address of an adapter.
    struct Unicast {
        address: Ipv6Addr,
        temporary: bool,
        preferred: bool,
    }

    /// The stable global address on the adapter that holds `routed`, else `routed` itself.
    /// Windows routes with a temporary (privacy) address that changes daily; a join code needs one that stays.
    pub fn stable_sibling(routed: Ipv6Addr) -> Option<Ipv6Host> {
        let adapters = adapters()?;
        let (scope, addresses) = adapters.into_iter().find(|(_, list)| list.iter().any(|unicast| unicast.address == routed))?;
        let stable = addresses
            .iter()
            .find(|unicast| unicast.preferred && !unicast.temporary && is_global_v6(unicast.address))
            .map_or(routed, |unicast| unicast.address);
        Some(Ipv6Host { address: stable, scope })
    }

    /// Every adapter's IPv6 interface index and unicast addresses.
    fn adapters() -> Option<Vec<(u32, Vec<Unicast>)>> {
        let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
        let mut size = FIRST_BUFFER_BYTES;
        let mut buffer: Vec<u64>;
        loop {
            buffer = vec![0u64; (size as usize).div_ceil(8)];
            let first = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
            // SAFETY: `buffer` is writable for `size` bytes and 8-byte aligned, as the API requires.
            let status = unsafe { GetAdaptersAddresses(u32::from(AF_INET6), flags, std::ptr::null(), first, &mut size) };
            match status {
                ERROR_SUCCESS => break,
                ERROR_BUFFER_OVERFLOW => continue,
                _ => return None,
            }
        }
        let mut found = Vec::new();
        let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: the API filled `buffer` with a linked list of adapters whose pointers stay inside it while
        // `buffer` lives; each node is read only through those pointers.
        unsafe {
            while let Some(node) = adapter.as_ref() {
                found.push((node.Ipv6IfIndex, unicasts(node)));
                adapter = node.Next;
            }
        }
        Some(found)
    }

    /// The IPv6 unicast addresses of one adapter node.
    ///
    /// # Safety
    /// `node` must come from a live `GetAdaptersAddresses` buffer.
    unsafe fn unicasts(node: &IP_ADAPTER_ADDRESSES_LH) -> Vec<Unicast> {
        let mut list = Vec::new();
        let mut entry = node.FirstUnicastAddress;
        // SAFETY: per this function's contract, every pointer in the list points into the live buffer.
        unsafe {
            while let Some(unicast) = entry.as_ref() {
                let raw = unicast.Address.lpSockaddr;
                if !raw.is_null() && (*raw).sa_family == AF_INET6 {
                    let v6 = &*raw.cast::<SOCKADDR_IN6>();
                    list.push(Unicast {
                        address: Ipv6Addr::from(v6.sin6_addr.u.Byte),
                        temporary: unicast.SuffixOrigin == IpSuffixOriginRandom,
                        preferred: unicast.DadState == IpDadStatePreferred,
                    });
                }
                entry = unicast.Next;
            }
        }
        list
    }
}

#[cfg(not(windows))]
mod platform {
    //! Other systems: the routed address, on no particular interface.

    use std::net::Ipv6Addr;

    use super::Ipv6Host;

    /// The routed address itself; only Windows builds ship.
    pub fn stable_sibling(routed: Ipv6Addr) -> Option<Ipv6Host> {
        Some(Ipv6Host { address: routed, scope: 0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_ipv4_excludes_private_shared_and_unset_addresses() {
        for text in ["0.0.0.0", "10.1.2.3", "192.168.1.1", "172.16.0.1", "100.64.0.1", "100.127.255.255", "127.0.0.1", "169.254.1.1"] {
            assert!(!is_public_v4(text.parse().unwrap()), "{text} counted as public");
        }
        for text in ["8.8.8.8", "100.63.0.1", "100.128.0.1", "203.1.113.9"] {
            assert!(is_public_v4(text.parse().unwrap()), "{text} counted as not public");
        }
    }

    #[test]
    fn global_ipv6_is_2000_slash_3_without_documentation() {
        assert!(is_global_v6("2600:1010::1".parse().unwrap()));
        assert!(!is_global_v6("2001:db8::1".parse().unwrap()));
        assert!(!is_global_v6("fe80::1".parse().unwrap()));
        assert!(!is_global_v6("fd00::1".parse().unwrap()));
    }
}
