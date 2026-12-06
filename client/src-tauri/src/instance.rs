// Which app profile this process runs as: the normal app, or a dev test instance with its own data folder.
use serde::Serialize;

/// Env var naming the dev test instance (set by `scripts/build/dev-instance.mjs`).
const NAME_VAR: &str = "GC_INSTANCE";
/// Env var that turns Battlefront launches off in a test instance (`1`).
const NO_GAME_VAR: &str = "GC_INSTANCE_NO_GAME";
/// Env var that replaces the EA persona shown as the player's name in a test instance (for anonymous recordings).
const DISPLAY_NAME_VAR: &str = "GC_INSTANCE_DISPLAY_NAME";
/// Longest allowed display name override.
const MAX_DISPLAY_NAME_LEN: usize = 24;
/// Identifier of the normal app; a test instance appends `.dev-<name>` so its data folder is separate.
const BASE_IDENTIFIER: &str = "com.battlefront.conquest";
/// Longest allowed instance name.
const MAX_NAME_LEN: usize = 24;

/// A validated instance name: lowercase letters, digits, and dashes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Name(String);

impl TryFrom<&str> for Name {
    type Error = String;

    // Accepts names that are safe inside an identifier and a folder name.
    fn try_from(raw: &str) -> Result<Self, Self::Error> {
        let name = raw.trim();
        let valid = !name.is_empty()
            && !name.starts_with('-')
            && name.len() <= MAX_NAME_LEN
            && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if valid {
            Ok(Self(name.to_string()))
        } else {
            Err(format!("{NAME_VAR}={raw:?} is not a valid instance name (a-z, 0-9, -, no leading dash, at most {MAX_NAME_LEN})."))
        }
    }
}

/// A validated display name override: ASCII letters, digits, `_`, `.`, and `-`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DisplayName(String);

impl TryFrom<&str> for DisplayName {
    type Error = String;

    // Accepts short plain names that pass safely through the runas command line and the lobby.
    fn try_from(raw: &str) -> Result<Self, Self::Error> {
        let name = raw.trim();
        let valid = !name.is_empty()
            && name.len() <= MAX_DISPLAY_NAME_LEN
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'));
        if valid {
            Ok(Self(name.to_string()))
        } else {
            Err(format!(
                "{DISPLAY_NAME_VAR}={raw:?} is not a valid display name (A-Z, a-z, 0-9, _ . -, at most {MAX_DISPLAY_NAME_LEN})."
            ))
        }
    }
}

/// Whether this process may start Battlefront.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Game {
    On,
    Off,
}

/// The profile this process runs as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Profile {
    Main,
    Test { name: Name, game: Game, display_name: Option<DisplayName> },
}

/// What the web page learns about the profile.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    instance: Option<Name>,
    game_enabled: bool,
    display_name: Option<DisplayName>,
}

impl Profile {
    /// Reads the profile from the environment; release builds always run as the main app.
    pub fn from_env() -> Result<Self, String> {
        let raw = std::env::var(NAME_VAR).unwrap_or_default();
        if !cfg!(debug_assertions) || raw.trim().is_empty() {
            return Ok(Self::Main);
        }
        let game = if std::env::var(NO_GAME_VAR).is_ok_and(|value| value == "1") { Game::Off } else { Game::On };
        let display_name = match std::env::var(DISPLAY_NAME_VAR) {
            Ok(value) if !value.trim().is_empty() => Some(DisplayName::try_from(value.as_str())?),
            _ => None,
        };
        Ok(Self::Test { name: Name::try_from(raw.as_str())?, game, display_name })
    }

    /// Points the app at this profile's own data folder and labels its window.
    pub fn apply(&self, config: &mut tauri::Config) {
        let Self::Test { name, .. } = self else { return };
        config.identifier = format!("{BASE_IDENTIFIER}.dev-{}", name.0);
        for window in &mut config.app.windows {
            window.title = format!("{} [{}]", window.title, name.0);
        }
    }

    /// Fails when this test instance was started with Battlefront turned off.
    pub fn ensure_game_allowed(&self) -> Result<(), String> {
        match self {
            Self::Test { name, game: Game::Off, .. } => {
                Err(format!("Battlefront is turned off in test instance {} (--no-game).", name.0))
            }
            _ => Ok(()),
        }
    }

    /// False for a test instance with the game off: it never needs the Kyber token, so it skips the EA sign-in.
    pub fn signs_in_to_kyber(&self) -> bool {
        !matches!(self, Self::Test { game: Game::Off, .. })
    }

    /// Debug builds: a test instance signs in to EOS as its own player, in the Device ID slot named after it.
    #[cfg(debug_assertions)]
    pub fn eos_slot(&self) -> Option<crate::eos::slot::Name> {
        let Self::Test { name, .. } = self else { return None };
        crate::eos::slot::Name::try_from(name.0.as_str()).ok()
    }

    /// The profile as the web page sees it.
    pub fn view(&self) -> ProfileView {
        match self {
            Self::Main => ProfileView { instance: None, game_enabled: true, display_name: None },
            Self::Test { name, game, display_name } => ProfileView {
                instance: Some(name.clone()),
                game_enabled: *game == Game::On,
                display_name: display_name.clone(),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_accepts_slugs_and_rejects_paths() {
        assert!(Name::try_from("b").is_ok());
        assert!(Name::try_from("pc-2").is_ok());
        assert!(Name::try_from("").is_err());
        assert!(Name::try_from("B").is_err());
        assert!(Name::try_from("--help").is_err());
        assert!(Name::try_from("..\\x").is_err());
        assert!(Name::try_from("a".repeat(MAX_NAME_LEN + 1).as_str()).is_err());
    }

    #[test]
    fn display_name_accepts_plain_names_only() {
        assert!(DisplayName::try_from("Player").is_ok());
        assert!(DisplayName::try_from("Rebel_01.x-y").is_ok());
        assert!(DisplayName::try_from("").is_err());
        assert!(DisplayName::try_from("two words").is_err());
        assert!(DisplayName::try_from("a\"&b").is_err());
        assert!(DisplayName::try_from("a".repeat(MAX_DISPLAY_NAME_LEN + 1).as_str()).is_err());
    }

    #[test]
    fn test_profile_gets_own_identifier_and_title() {
        let mut config = tauri::Config::default();
        config.identifier = BASE_IDENTIFIER.to_string();
        config.app.windows.push(tauri::utils::config::WindowConfig { title: "GC".into(), ..Default::default() });
        let profile = Profile::Test { name: Name::try_from("b").unwrap(), game: Game::On, display_name: None };
        profile.apply(&mut config);
        assert_eq!(config.identifier, "com.battlefront.conquest.dev-b");
        assert_eq!(config.app.windows[0].title, "GC [b]");
    }

    #[test]
    fn game_off_blocks_launches() {
        let off = Profile::Test { name: Name::try_from("b").unwrap(), game: Game::Off, display_name: None };
        assert!(off.ensure_game_allowed().is_err());
        assert!(Profile::Main.ensure_game_allowed().is_ok());
        assert!(!off.signs_in_to_kyber());
        assert!(Profile::Main.signs_in_to_kyber());
    }

    #[test]
    fn test_instances_get_their_own_eos_slot() {
        let test = Profile::Test { name: Name::try_from("dev-2").unwrap(), game: Game::On, display_name: None };
        assert_eq!(test.eos_slot(), Some(crate::eos::slot::Name::try_from("dev-2").unwrap()));
        assert_eq!(Profile::Main.eos_slot(), None);
    }
}
