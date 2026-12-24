//! The version gate: whether a client may play on this server, and what both ends are told when it may not.

use gc_protocol::{ClientVersion, PROTOCOL_VERSION};

/// Which end of a refused join has to update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mismatch {
    /// The joining app is older than this server.
    ClientOutdated,
    /// This server is older than the joining app.
    HostOutdated,
}

impl Mismatch {
    /// The mismatch between `client` and this server, if any.
    #[must_use]
    pub fn of(client: &ClientVersion) -> Option<Self> {
        match client.protocol().cmp(&PROTOCOL_VERSION) {
            std::cmp::Ordering::Less => Some(Self::ClientOutdated),
            std::cmp::Ordering::Greater => Some(Self::HostOutdated),
            std::cmp::Ordering::Equal => None,
        }
    }

    /// The error code and message of a refused join. Apps before the check show the message as it is.
    #[must_use]
    pub fn error(self) -> (&'static str, &'static str) {
        match self {
            Self::ClientOutdated => ("client_outdated", "Your app is out of date. Update Galactic Conquest to join."),
            Self::HostOutdated => ("host_outdated", "The host's app is out of date, so you cannot join."),
        }
    }

    /// The chat line that follows the joiner's name.
    #[must_use]
    pub fn notice(self, client: &ClientVersion) -> String {
        let release = client.release().map_or_else(String::new, |release| format!(" ({release})"));
        match self {
            Self::ClientOutdated => format!("tried to join, but their app{release} is out of date"),
            Self::HostOutdated => format!("tried to join with a newer app{release}. The host is out of date"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A client reporting `protocol` and `release`.
    fn client(protocol: Option<u32>, release: Option<&str>) -> ClientVersion {
        ClientVersion { protocol, release: release.map(str::to_owned) }
    }

    #[test]
    fn only_the_same_protocol_gets_in() {
        assert_eq!(Mismatch::of(&client(Some(PROTOCOL_VERSION), None)), None);
        assert_eq!(Mismatch::of(&client(None, None)), Some(Mismatch::ClientOutdated));
        assert_eq!(Mismatch::of(&client(Some(PROTOCOL_VERSION + 1), None)), Some(Mismatch::HostOutdated));
    }

    #[test]
    fn a_notice_carries_only_a_real_release_number() {
        let line = Mismatch::ClientOutdated.notice(&client(Some(2), Some("0.1.1")));
        assert_eq!(line, "tried to join, but their app (0.1.1) is out of date");
        let junk = Mismatch::ClientOutdated.notice(&client(Some(2), Some("<b>free credits</b>")));
        assert_eq!(junk, "tried to join, but their app is out of date");
    }
}
