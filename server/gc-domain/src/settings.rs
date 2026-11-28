//! Host campaign settings: era factions, maps, galaxy, win rule, lobby size, bots, shop, mods, and balance.

use gc_content::{Balance, Content, Era, PerSide, Playable, Side, Slug};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Longest accepted mod thumbnail URL.
const MAX_PICTURE_URL_LEN: usize = 512;
/// Longest accepted mod list.
pub const MAX_MODS: usize = 512;
/// Fewest and most players a campaign allows; the count moves in steps of 2.
pub const PLAYER_RANGE: (u32, u32) = (2, 64);

/// Battle size when bots fill to capacity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BattleSize {
    /// Each game mode's vanilla player count (8 in Heroes Versus Villains, 40 in Supremacy). When there are
    /// more humans than that, bots only even up the sides.
    Vanilla,
    /// Max players in every mode. Older saves lack the field and keep this.
    #[default]
    Custom,
}

/// How the campaign is won.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WinCondition {
    /// Own every capturable planet.
    #[default]
    AllPlanets,
    /// Own the enemy capital.
    Capital,
}

/// Which side a player who joins a running campaign gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LateJoin {
    /// The smaller side, fixed.
    #[default]
    AutoBalance,
    /// The player picks a side once in the lobby before entering.
    PlayerChooses,
}

/// The shared difficulty: it sets the campaign AI's strategy and Kyber's bot aim together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BotDifficulty {
    /// Forgiving strategy; bots aim like knight.
    Padawan,
    /// Sound strategy; little aim noise.
    #[default]
    Knight,
    /// Strategy that looks ahead; less aim noise than padawan and knight.
    Master,
}

impl BotDifficulty {
    /// The cruel AI's credit multiplier at this level, on every credit it earns (not its starting treasury).
    #[must_use]
    pub const fn cruel_factor(self) -> u64 {
        match self {
            BotDifficulty::Padawan => 2,
            BotDifficulty::Knight => 3,
            BotDifficulty::Master => 4,
        }
    }

    /// Kyber's `AutoPlayers.AimNoiseScale` for this level; padawan keeps knight-level bots by design.
    #[must_use]
    pub const fn aim_noise_scale(self) -> u32 {
        match self {
            BotDifficulty::Padawan | BotDifficulty::Knight => 3,
            BotDifficulty::Master => 2,
        }
    }

    /// Singleplayer caps on bot reinforcements alive at once on one team, as (per kit, per team). `large` is a
    /// battle of 20 or more per side; anything smaller uses the 8v8 caps. Humans alive as reinforcements count
    /// toward both caps.
    #[must_use]
    pub const fn bot_reinforcement_caps(self, large: bool) -> BotCaps {
        let (per_kit, per_team) = match (self, large) {
            (BotDifficulty::Padawan, false) => (3, 2),
            (BotDifficulty::Knight, false) => (3, 3),
            (BotDifficulty::Master, false) => (3, 4),
            (BotDifficulty::Padawan, true) => (5, 5),
            (BotDifficulty::Knight, true) => (5, 7),
            (BotDifficulty::Master, true) => (5, 9),
        };
        BotCaps { per_kit, per_team }
    }
}

/// Bot reinforcements one team may have alive at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotCaps {
    /// Alive at once of one reinforcement.
    pub per_kit: u32,
    /// Alive at once of every reinforcement together.
    pub per_team: u32,
}

/// Players per side from which a battle counts as large (the 20v20 caps).
pub const LARGE_BATTLE_SIDE: u32 = 20;

/// One mod in the campaign's server-scope mod list; only a singleplayer campaign takes one without a Nexus link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModEntry {
    /// Mod name as Kyber reports it.
    pub name: String,
    /// Mod version as Kyber reports it.
    pub version: String,
    /// Nexus mod id (positive); none for a mod without a Nexus link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nexus_mod_id: Option<u64>,
    /// Nexus file id (positive); set exactly when the mod id is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nexus_file_id: Option<u64>,
    /// Download size in bytes, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<u64>,
    /// Thumbnail URL; must be an https nexusmods.com image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture_url: Option<String>,
}

impl ModEntry {
    /// Checks the entry's own fields.
    ///
    /// # Errors
    /// Returns a message for empty names, zero or half-set ids, or a thumbnail outside nexusmods.com.
    pub fn check(&self) -> Result<(), String> {
        if self.name.is_empty() || self.version.is_empty() {
            return Err("Mod name and version must not be empty".to_owned());
        }
        match (self.nexus_mod_id, self.nexus_file_id) {
            (None, None) => {}
            (Some(mod_id), Some(file_id)) if mod_id > 0 && file_id > 0 => {}
            _ => return Err("Nexus mod and file ids must both be positive, or both absent".to_owned()),
        }
        match &self.picture_url {
            Some(url) if url.len() > MAX_PICTURE_URL_LEN || !is_nexus_image(url) => {
                Err("Thumbnail must be an https nexusmods.com image".to_owned())
            }
            _ => Ok(()),
        }
    }

    /// True when the entry has a Nexus file, so other players can download it.
    #[must_use]
    pub fn is_linked(&self) -> bool {
        self.nexus_mod_id.is_some()
    }

    /// True when two entries name the same Kyber mod (name and version).
    #[must_use]
    pub fn same_mod(&self, other: &ModEntry) -> bool {
        self.name == other.name && self.version == other.version
    }

    /// True for the main IOI mod (Instant Online Improvements); its compatibility patch has another title.
    #[must_use]
    pub fn is_ioi(&self) -> bool {
        self.name.to_lowercase().contains("instant online improvements")
    }
}

/// Serde default for settings that older saves lack and that start on.
fn on_by_default() -> bool {
    true
}

/// True for an `https://` URL whose host is `nexusmods.com` or a subdomain of it.
fn is_nexus_image(url: &str) -> bool {
    let Some(rest) = url.get(..8).filter(|scheme| scheme.eq_ignore_ascii_case("https://")).map(|_| &url[8..]) else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    let host = host_port.split(':').next().unwrap_or_default().to_ascii_lowercase();
    host == "nexusmods.com" || host.ends_with(".nexusmods.com")
}

/// Everything the host chooses for a campaign. Never holds secrets: it is shown to every player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[expect(clippy::struct_excessive_bools, reason = "independent host toggles mirrored one to one on the wire")]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Campaign display name.
    pub name: String,
    /// Faction playing each side slot.
    pub factions: PerSide<Slug>,
    /// Plays battles on any world under the matchup's EraLock, which needs IOI. Off (default) plays native maps: every
    /// battle on a world of the matchup's era with no EraLock, which needs a same-era matchup.
    #[serde(default)]
    pub expanded_maps: bool,
    /// Galaxy id.
    pub galaxy_id: Slug,
    /// Win rule.
    pub win_condition: WinCondition,
    /// Most players: even, within [`PLAYER_RANGE`].
    pub max_players: u32,
    /// Battle size when bots fill to capacity; older saves lack it.
    #[serde(default)]
    pub battle_size: BattleSize,
    /// Side rule for players joining after the start; older saves lack it.
    #[serde(default)]
    pub late_join: LateJoin,
    /// Lets bots on human teams spawn reinforcements and vehicles from the side's bot quota (heroes stay with players).
    pub allow_ai_reinforcements: bool,
    /// Fills uneven teams with bots.
    pub bot_fill_teams: bool,
    /// Fills matches with bots up to the battle size.
    pub bot_fill_capacity: bool,
    /// The shared difficulty: AI strategy and bot aim.
    pub bot_difficulty: BotDifficulty,
    /// Singleplayer: the AI side starts with and earns more credits, by difficulty.
    pub cruel_ai: bool,
    /// Debug: skip Kyber and auto-win battles for the host side.
    pub debug_skip_battles: bool,
    /// Sides can buy from the shop; off removes the shop for every player and the AI. Older saves lack it.
    #[serde(default = "on_by_default")]
    pub shop_enabled: bool,
    /// Server-scope Nexus mods every player must have.
    pub mods: Vec<ModEntry>,
    /// Campaign balance.
    pub gameplay: Balance,
}

/// Settings that cannot be used with the loaded content.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct SettingsError(pub String);

impl Settings {
    /// Shipped defaults: rebels against the empire on the default galaxy named in `defaults.json`.
    ///
    /// # Panics
    /// Panics if the hard-coded default ids are not slugs, which a unit test rules out.
    #[must_use]
    pub fn defaults() -> Self {
        let slug = |text: &str| Slug::parse(text).expect("default ids are slugs");
        Self {
            name: "New campaign".to_owned(),
            factions: PerSide::new(slug("rebel-alliance"), slug("galactic-empire")),
            expanded_maps: false,
            galaxy_id: gc_content::default_galaxy_id(),
            win_condition: WinCondition::AllPlanets,
            max_players: PLAYER_RANGE.1,
            battle_size: BattleSize::Vanilla,
            late_join: LateJoin::AutoBalance,
            allow_ai_reinforcements: false,
            bot_fill_teams: false,
            bot_fill_capacity: false,
            bot_difficulty: BotDifficulty::Knight,
            cruel_ai: false,
            debug_skip_battles: false,
            shop_enabled: true,
            mods: Vec::new(),
            gameplay: Balance::shipped(),
        }
    }

    /// Reads host settings JSON over the defaults and validates them against `content`. Unlike a later patch, the
    /// settings a campaign is created with may name its mods (a dedicated server's config lists them here).
    ///
    /// # Errors
    /// Returns [`SettingsError`] for malformed values or content the settings do not fit.
    pub fn from_json(input: &Value, content: &Content) -> Result<Self, SettingsError> {
        match input {
            Value::Null => Settings::defaults().validated(content),
            Value::Object(patch) => {
                let mut settings = Settings::defaults().patched(patch, content)?;
                if let Some(mods) = patch.get("mods") {
                    settings.mods = serde_json::from_value(mods.clone()).map_err(|err| SettingsError(format!("mods: {err}")))?;
                    settings = settings.validated(content)?;
                }
                Ok(settings)
            }
            _ => Err(SettingsError("Campaign settings must be an object".to_owned())),
        }
    }

    /// Applies a host patch: `factions` and `gameplay` merge deeply, other keys replace; `mods` is ignored.
    ///
    /// # Errors
    /// Returns [`SettingsError`] for malformed values or content the result does not fit.
    pub fn patched(&self, patch: &Map<String, Value>, content: &Content) -> Result<Self, SettingsError> {
        let base = Settings { max_players: snap_player_cap(self.max_players), ..self.clone() };
        let Ok(Value::Object(mut next)) = serde_json::to_value(&base) else {
            return Err(SettingsError("Settings could not be encoded".to_owned()));
        };
        for (key, value) in patch {
            match (key.as_str(), value) {
                ("mods" | "gameplay", _) => {}
                ("factions", Value::Object(sides)) => {
                    let factions = next.entry("factions").or_insert(Value::Null);
                    if let Value::Object(current) = factions {
                        current.extend(sides.iter().map(|(side, id)| (side.clone(), id.clone())));
                    }
                }
                _ => {
                    next.insert(key.clone(), value.clone());
                }
            }
        }
        let gameplay = match patch.get("gameplay") {
            Some(gameplay) => self.gameplay.patched(gameplay).map_err(|err| SettingsError(err.to_string()))?,
            None => self.gameplay.clone(),
        };
        next.insert("gameplay".to_owned(), serde_json::to_value(&gameplay).map_err(|err| SettingsError(err.to_string()))?);
        let settings: Settings = serde_json::from_value(Value::Object(next)).map_err(|err| SettingsError(err.to_string()))?;
        settings.validated(content)
    }

    /// Returns the settings when they fit the loaded content.
    ///
    /// # Errors
    /// Returns the first problem: field ranges, unknown or identical factions, a matchup with no shipped
    /// EraLock, an unknown galaxy, a capital
    /// win on a map without capitals, or mismatched upgrade ladders. Battle coverage depends on the hosting
    /// and is checked by [`Settings::check_coverage`].
    pub fn validated(self, content: &Content) -> Result<Self, SettingsError> {
        self.check_fields()?;
        let galaxy = content.galaxy(self.galaxy_id.as_str()).ok_or_else(|| {
            let available: Vec<String> = content.galaxies().map(|entry| entry.value.id().to_string()).collect();
            SettingsError(format!("Unknown galaxy \"{}\"; available: {}", self.galaxy_id, list_or_none(&available)))
        })?;
        for side in Side::BOTH {
            if content.faction(self.factions[side].as_str()).is_none() {
                let available: Vec<String> = content.factions().map(|entry| entry.value.id.to_string()).collect();
                return Err(SettingsError(format!(
                    "Unknown faction \"{}\"; available: {}",
                    self.factions[side],
                    list_or_none(&available)
                )));
            }
        }
        if self.factions[Side::A] == self.factions[Side::B] {
            return Err(SettingsError(format!(
                "Side A and Side B must use different factions (\"{}\" selected for both)",
                self.factions[Side::A]
            )));
        }
        if content.era_locks().for_matchup(self.factions[Side::A].as_str(), self.factions[Side::B].as_str()).is_none() {
            let supported: Vec<String> =
                content.era_locks().all().iter().map(|lock| format!("{} vs {}", lock.factions.0, lock.factions.1)).collect();
            return Err(SettingsError(format!(
                "{} vs {} has no supported EraLock; supported matchups: {}",
                self.factions[Side::A],
                self.factions[Side::B],
                list_or_none(&supported)
            )));
        }
        if !self.expanded_maps && self.native_era().is_none() {
            return Err(SettingsError(format!(
                "Expanded maps off needs a same-era matchup; {} vs {} is cross-era",
                self.factions[Side::A],
                self.factions[Side::B]
            )));
        }
        if self.win_condition == WinCondition::Capital && !galaxy.supports_capitals_for(&self.factions) {
            return Err(SettingsError(format!(
                "Win condition \"capital\" requires a galaxy with both side capitals; \"{}\" does not support capitals",
                self.galaxy_id
            )));
        }
        let ladders = content.check_ladders(&self.gameplay);
        if let Some(issue) = ladders.first() {
            return Err(SettingsError(issue.message().to_owned()));
        }
        Ok(self)
    }

    /// Refuses a galaxy the campaign cannot play: a battle with no option its EraLock runs, or (in
    /// multiplayer) only CO-OP options, and no fallback.
    ///
    /// # Errors
    /// Returns [`SettingsError`] naming every such battle.
    pub fn check_coverage(&self, content: &Content, singleplayer: bool) -> Result<(), SettingsError> {
        let Some(galaxy) = content.galaxy(self.galaxy_id.as_str()) else { return Ok(()) };
        // Native maps (expanded maps off) move every battle onto the era's worlds at the start, so only the CO-OP
        // rule applies to them here.
        let rules = if self.expanded_maps {
            crate::selection::playable(content, self, singleplayer)
        } else {
            Playable::new(None, content.maps(), singleplayer)
        };
        let coverage = rules.check_galaxy(galaxy);
        if coverage.is_empty() {
            return Ok(());
        }
        Err(SettingsError(format!(
            "Galaxy \"{}\" is incompatible with {} vs {}: {}",
            galaxy.name(),
            self.factions[Side::A],
            self.factions[Side::B],
            coverage.join("; ")
        )))
    }

    /// The era native maps play in: the matchup's era when both factions are one era's pair.
    #[must_use]
    pub fn native_era(&self) -> Option<Era> {
        Era::of_matchup(self.factions[Side::A].as_str(), self.factions[Side::B].as_str())
    }

    /// True when the campaign's mods include IOI (any version); only then do the battles IOI cannot run matter.
    #[must_use]
    pub fn runs_ioi(&self) -> bool {
        self.mods.iter().any(ModEntry::is_ioi)
    }

    /// True when the mod list carries IOI 7.02, which expanded maps need.
    #[must_use]
    pub fn runs_ioi_702(&self) -> bool {
        self.mods.iter().any(|entry| entry.is_ioi() && entry.version.trim().starts_with("7.02"))
    }

    /// Refuses expanded maps without IOI 7.02 in the mod list.
    ///
    /// # Errors
    /// Returns a [`SettingsError`] naming the missing mod.
    pub fn check_expanded_maps(&self) -> Result<(), SettingsError> {
        if self.expanded_maps && !self.runs_ioi_702() {
            return Err(SettingsError("Expanded maps need IOI 7.02 in the mod list".to_owned()));
        }
        Ok(())
    }

    /// Checks value ranges that do not depend on content.
    fn check_fields(&self) -> Result<(), SettingsError> {
        let (min, max) = PLAYER_RANGE;
        if !(min..=max).contains(&self.max_players) || !self.max_players.is_multiple_of(2) {
            return Err(SettingsError(format!("maxPlayers must be an even number from {min} to {max}")));
        }
        if self.mods.len() > MAX_MODS {
            return Err(SettingsError(format!("At most {MAX_MODS} mods")));
        }
        self.mods.iter().try_for_each(ModEntry::check).map_err(SettingsError)
    }
}

/// Clamps a saved player cap into the range and even steps, rounding down.
fn snap_player_cap(players: u32) -> u32 {
    let (min, max) = PLAYER_RANGE;
    (players.clamp(min, max) / 2) * 2
}

/// Joins ids for an error message, or `(none)`.
fn list_or_none(ids: &[String]) -> String {
    if ids.is_empty() { "(none)".to_owned() } else { ids.join(", ") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nexus_images_must_be_https_on_nexusmods() {
        assert!(is_nexus_image("https://staticdelivery.nexusmods.com/a.png"));
        assert!(is_nexus_image("HTTPS://nexusmods.com/x"));
        assert!(!is_nexus_image("http://nexusmods.com/x"));
        assert!(!is_nexus_image("https://evil.com/nexusmods.com"));
        assert!(!is_nexus_image("https://nexusmods.com.evil.com/x"));
        assert!(!is_nexus_image("https://nexusmods.com@evil.com/x"));
        assert!(!is_nexus_image("https://evilnexusmods.com/x"));
    }

    #[test]
    fn defaults_are_valid_ids() {
        let settings = Settings::defaults();
        assert_eq!(settings.galaxy_id, gc_content::default_galaxy_id());
        assert_eq!(settings.bot_difficulty.aim_noise_scale(), 3);
    }

    #[test]
    fn saved_player_caps_snap_into_the_even_range() {
        assert_eq!([1, 2, 7, 40, 64, 70].map(snap_player_cap), [2, 2, 6, 40, 64, 64]);
    }
}
