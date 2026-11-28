//! Who a remote address counts as for limits: an IPv4 address, or the /64 network of an IPv6 one.

use std::fmt;
use std::net::{IpAddr, Ipv6Addr};

/// Leading bits of an IPv6 address that name one client. One subscriber usually gets a whole /64, so
/// counting single IPv6 addresses would hand every client 2^64 fresh budgets. A shorter prefix would
/// make neighbours on one provider share a budget.
const IPV6_CLIENT_BITS: u32 = 64;

/// The limit key of one remote address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key(IpAddr);

impl Key {
    /// The key of `ip`: IPv4 and IPv4-mapped addresses whole, other IPv6 addresses cut to their /64.
    #[must_use]
    pub fn of(ip: IpAddr) -> Self {
        match ip.to_canonical() {
            IpAddr::V4(v4) => Self(IpAddr::V4(v4)),
            IpAddr::V6(v6) => {
                let mask = u128::MAX << (128 - IPV6_CLIENT_BITS);
                Self(IpAddr::V6(Ipv6Addr::from(u128::from(v6) & mask)))
            }
        }
    }
}

impl fmt::Display for Key {
    /// Prints the address, or the network address of an IPv6 /64.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Parses an address for a test.
    fn key(text: &str) -> Key {
        Key::of(text.parse().unwrap())
    }

    #[test]
    fn ipv6_addresses_in_one_64_share_a_key_and_ipv4_stays_whole() {
        assert_eq!(key("2001:db8:1:2::1"), key("2001:db8:1:2:ffff:ffff:ffff:ffff"));
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
        assert_ne!(key("10.0.0.1"), key("10.0.0.2"));
        assert_eq!(key("::ffff:10.0.0.1"), key("10.0.0.1"));
    }
}
