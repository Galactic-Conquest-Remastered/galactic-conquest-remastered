// Nexus download allowlist, the restricted download client (SSRF guard), and Mod Manager Download links.
use std::sync::OnceLock;
use std::time::Duration;

use reqwest::Url;
use reqwest::redirect::Policy;

use super::nexus_auth::{BROWSER_USER_AGENT, GAME_DOMAIN};

const MAX_REDIRECTS: usize = 5;
// Domains (and their subdomains) that may serve file downloads.
const DOWNLOAD_DOMAINS: [&str; 2] = ["nexusmods.com", "nexus-cdn.com"];

// True when the URL is plain https with no credentials and the default port.
fn is_plain_https(url: &Url) -> bool {
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.port().is_none()
}

// True for an https URL on a Nexus download domain or one of its subdomains.
pub fn is_download_url(url: &Url) -> bool {
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else { return false };
    is_plain_https(url) && DOWNLOAD_DOMAINS.iter().any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

// The Battlefront II file a Mod Manager Download (nxm) link names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NxmLink {
    pub mod_id: u64,
    pub file_id: u64,
}

// Parses nxm://starwarsbattlefront22017/mods/<id>/files/<fid>; None for anything else.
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
    Some(NxmLink { mod_id, file_id })
}

#[cfg(test)]
mod nxm_link_tests {
    use super::*;

    #[test]
    fn reads_the_mod_and_file_ids() {
        let url = Url::parse("nxm://starwarsbattlefront22017/mods/12/files/34?key=abc&expires=999&user_id=1").unwrap();
        assert_eq!(parse_nxm_link(&url), Some(NxmLink { mod_id: 12, file_id: 34 }));
    }

    #[test]
    fn rejects_other_games_and_zero_ids() {
        assert!(parse_nxm_link(&Url::parse("nxm://skyrim/mods/12/files/34").unwrap()).is_none());
        assert!(parse_nxm_link(&Url::parse("nxm://starwarsbattlefront22017/mods/0/files/34").unwrap()).is_none());
    }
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
fn build_client(allow: fn(&Url) -> bool, read_timeout: Duration) -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .user_agent(BROWSER_USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(read_timeout)
        .redirect(allowlisted(allow))
        .build()
        .unwrap_or_default()
}

// Client for file downloads; redirects stay on Nexus download domains and stalls time out.
pub fn download_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_client(is_download_url, Duration::from_secs(30)))
}

#[cfg(test)]
mod tests {
    use super::*;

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
