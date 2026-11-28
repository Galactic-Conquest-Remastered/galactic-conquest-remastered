// Allowlists and restricted HTTP clients for the Nexus hosts we fetch from (SSRF guard).
use std::sync::OnceLock;
use std::time::Duration;

use reqwest::Url;
use reqwest::redirect::Policy;

use super::nexus_auth::{BROWSER_USER_AGENT, GAME_DOMAIN};

const MAX_REDIRECTS: usize = 5;
// Hosts that may serve a Nexus mod page.
const PAGE_HOSTS: [&str; 2] = ["www.nexusmods.com", "nexusmods.com"];
// Domains (and their subdomains) that may serve file downloads.
const DOWNLOAD_DOMAINS: [&str; 2] = ["nexusmods.com", "nexus-cdn.com"];

// True when the URL is plain https with no credentials and the default port.
fn is_plain_https(url: &Url) -> bool {
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.port().is_none()
}

// True for an https URL on a Nexus mod page host.
pub fn is_page_host(url: &Url) -> bool {
    is_plain_https(url) && url.host_str().is_some_and(|host| PAGE_HOSTS.contains(&host.to_ascii_lowercase().as_str()))
}

// True for an https URL on a Nexus download domain or one of its subdomains.
pub fn is_download_url(url: &Url) -> bool {
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else { return false };
    is_plain_https(url) && DOWNLOAD_DOMAINS.iter().any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

// One-time authorization in an nxm link: the key and expiry Nexus adds so non-premium downloads work.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NxmAuth {
    pub key: String,
    pub expires: String,
}

// A parsed nxm link: the file to fetch and, when the link carries one, the key that authorizes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NxmLink {
    pub mod_id: u64,
    pub file_id: u64,
    pub auth: Option<NxmAuth>,
}

// Parses nxm://starwarsbattlefront22017/mods/<id>/files/<fid>?key=...&expires=...; None for anything else.
pub fn parse_nxm_link(url: &Url) -> Option<NxmLink> {
    if !url.scheme().eq_ignore_ascii_case("nxm") {
        return None;
    }
    let game = url.host_str()?;
    if !game.eq_ignore_ascii_case(GAME_DOMAIN) {
        return None;
    }
    let segments: Vec<&str> = url.path_segments()?.collect();
    let [mods_seg, mod_id_str, files_seg, file_id_str] = segments.as_slice() else {
        return None;
    };
    if *mods_seg != "mods" || *files_seg != "files" {
        return None;
    }
    let mod_id = mod_id_str.parse::<u64>().ok()?;
    let file_id = file_id_str.parse::<u64>().ok()?;
    if mod_id == 0 || file_id == 0 {
        return None;
    }
    let mut key = None;
    let mut expires = None;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "key" => key = Some(value.into_owned()),
            "expires" => expires = Some(value.into_owned()),
            _ => {}
        }
    }
    let auth = match (key, expires) {
        (Some(key), Some(expires)) if !key.is_empty() && !expires.is_empty() => Some(NxmAuth { key, expires }),
        _ => None,
    };
    Some(NxmLink { mod_id, file_id, auth })
}

#[cfg(test)]
mod nxm_link_tests {
    use super::*;

    #[test]
    fn keeps_key_and_expires_from_the_link() {
        let url = Url::parse("nxm://starwarsbattlefront22017/mods/12/files/34?key=abc&expires=999&user_id=1").unwrap();
        let link = parse_nxm_link(&url).expect("valid link");
        assert_eq!((link.mod_id, link.file_id), (12, 34));
        assert_eq!(link.auth, Some(NxmAuth { key: "abc".into(), expires: "999".into() }));
    }

    #[test]
    fn link_without_key_has_no_auth() {
        let url = Url::parse("nxm://starwarsbattlefront22017/mods/12/files/34").unwrap();
        assert_eq!(parse_nxm_link(&url).unwrap().auth, None);
    }

    #[test]
    fn rejects_other_games_and_zero_ids() {
        assert!(parse_nxm_link(&Url::parse("nxm://skyrim/mods/12/files/34").unwrap()).is_none());
        assert!(parse_nxm_link(&Url::parse("nxm://starwarsbattlefront22017/mods/0/files/34").unwrap()).is_none());
    }
}

// Extracts the mod id from https://[www.]nexusmods.com/<game>/mods/<digits>; None for anything else.
pub fn parse_mod_link(link: &str) -> Option<u64> {
    let url = Url::parse(link.trim()).ok()?;
    if !is_page_host(&url) {
        return None;
    }
    let mut segments: Vec<&str> = url.path_segments()?.collect();
    if segments.last() == Some(&"") {
        segments.pop();
    }
    let [game, mods, id] = segments.as_slice() else { return None };
    if !game.eq_ignore_ascii_case(GAME_DOMAIN) || *mods != "mods" || !id.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    id.parse().ok()
}

// Redirect policy that only follows hops the predicate allows.
fn allowlisted(allow: fn(&Url) -> bool) -> Policy {
    Policy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            attempt.error("too many redirects")
        } else if allow(attempt.url()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

// Builds a client whose redirects stay on the allowlist.
fn build_client(allow: fn(&Url) -> bool, read_timeout: Option<Duration>) -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut builder = reqwest::Client::builder()
        .user_agent(BROWSER_USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .redirect(allowlisted(allow));
    if let Some(timeout) = read_timeout {
        builder = builder.read_timeout(timeout);
    }
    builder.build().unwrap_or_default()
}

// Client for mod page scrapes; redirects stay on Nexus page hosts.
pub fn page_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_client(is_page_host, None))
}

// Client for file downloads; redirects stay on Nexus download domains and stalls time out.
pub fn download_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_client(is_download_url, Some(Duration::from_secs(30))))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Only the canonical https mod page shape yields an id.
    #[test]
    fn parses_mod_links() {
        let ok = "https://www.nexusmods.com/starwarsbattlefront22017/mods/9291";
        assert_eq!(parse_mod_link(ok), Some(9291));
        assert_eq!(parse_mod_link(&format!("{ok}/?tab=files")), Some(9291));
        assert_eq!(parse_mod_link("https://nexusmods.com/starwarsbattlefront22017/mods/5"), Some(5));
        assert_eq!(parse_mod_link("https://www.nexusmods.com/starwarsbattlefront22017"), None);
        assert_eq!(parse_mod_link(""), None);
    }

    // Other schemes, hosts, credentials, ports, and query tricks are rejected.
    #[test]
    fn rejects_unsafe_links() {
        for link in [
            "http://127.0.0.1/starwarsbattlefront22017/mods/1",
            "https://evil.example/foo/mods/1?q=starwarsbattlefront22017",
            "http://www.nexusmods.com/starwarsbattlefront22017/mods/1",
            "https://user@www.nexusmods.com/starwarsbattlefront22017/mods/1",
            "https://www.nexusmods.com.evil.example/starwarsbattlefront22017/mods/1",
            "https://www.nexusmods.com:8443/starwarsbattlefront22017/mods/1",
            "https://www.nexusmods.com/otherGame/mods/1",
            "https://www.nexusmods.com/starwarsbattlefront22017/mods/1x",
        ] {
            assert_eq!(parse_mod_link(link), None, "{link}");
        }
    }

    // Downloads must be https on a Nexus domain.
    #[test]
    fn download_urls_are_allowlisted() {
        let ok = |text: &str| is_download_url(&Url::parse(text).unwrap());
        assert!(ok("https://cf-files.nexusmods.com/a.zip"));
        assert!(ok("https://premium-files.nexus-cdn.com/a.zip"));
        assert!(!ok("http://cf-files.nexusmods.com/a.zip"));
        assert!(!ok("https://evilnexusmods.com/a.zip"));
        assert!(!ok("https://127.0.0.1/a.zip"));
        assert!(!ok("https://nexusmods.com.evil.example/a.zip"));
    }
}
