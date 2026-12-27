//! Host campaign settings: era factions, maps, galaxy, win rule, lobby size, bots, shop, mods, and balance.

use gc_content::{Balance, Content, Era, PerSide, Playable, Side, Slug};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Longest accepted mod list.
pub const MAX_MODS: usize = 512;
/// Fewest and most players a campaign allows; the count moves in steps of 2.
pub const PLAYER_RANGE: (u32, u32) = (2, 64);
/// Most battle losses in a row the comeback setting may ask for; 0 turns the comeback off.
pub const MAX_COMEBACK_LOSSES: u32 = 10;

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
    /// Forgiving strategy; the most aim noise.
    Padawan,
    /// Sound strategy; little aim noise.
    #[default]
    Knight,
    /// Strategy that looks ahead; the least aim noise.
    Master,
}

impl BotDifficulty {
    /// Kyber's `AutoPlayers.AimNoiseScale` for this level: 4 padawan, 3 knight, 2 master.
    #[must_use]
    pub const fn aim_noise_scale(self) -> u32 {
        match self {
            BotDifficulty::Padawan => 4,
            BotDifficulty::Knight => 3,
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

/// One mod in the campaign's server-scope mod list, as the mod file names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModEntry {
    /// Mod name as Kyber reports it.
    pub name: String,
    /// Mod version as Kyber reports it.
    pub version: String,
    /// Download size in bytes, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<u64>,
}

impl ModEntry {
    /// Checks the entry's own fields.
    ///
    /// # Errors
    /// Returns a message for an empty name or version.
    pub fn check(&self) -> Result<(), String> {
        if self.name.is_empty() || self.version.is_empty() {
            return Err("Mod name and version must not be empty".to_owned());
        }
        Ok(())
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

    /// True for Battlefront+ or one of its own parts (`Battlefront Plus`, `BF+`, `BFPlus-…`), as the client tells. The
    /// shop does not run with it.
    #[must_use]
    pub fn is_battlefront_plus(&self) -> bool {
        names_battlefront_plus(&self.name)
    }
}

/// True when `name` has "battlefront" or a word-start "bf", then an optional space, `_` or `-`, then "+" or a whole
/// "plus".
fn names_battlefront_plus(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    (0..bytes.len()).any(|at| {
        let tail = &bytes[at..];
        let rest = if let Some(rest) = tail.strip_prefix(b"battlefront") {
            rest
        } else if let Some(rest) = tail.strip_prefix(b"bf").filter(|_| at == 0 || !bytes[at - 1].is_ascii_alphanumeric()) {
            rest
        } else {
            return false;
        };
        let rest = rest.strip_prefix(b" ").or_else(|| rest.strip_prefix(b"_")).or_else(|| rest.strip_prefix(b"-")).unwrap_or(rest);
        rest.starts_with(b"+") || rest.strip_prefix(b"plus").is_some_and(|after| !after.first().is_some_and(u8::is_ascii_lowercase))
    })
}

/// Serde default for settings that older saves lack and that start on.
fn on_by_default() -> bool {
    true
}

/// Serde default for the comeback threshold, which older saves lack: four losses in a row.
fn default_comeback_losses() -> u32 {
    4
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
    /// Battle losses in a row (attacks and defences) that give a side the comeback bonus until it next wins; 0 is off.
    /// Older saves lack it.
    #[serde(default = "default_comeback_losses")]
    pub comeback_after_losses: u32,
    /// Server-scope mods every player must have.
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
            allow_ai_reinforcements: true,
            bot_fill_teams: false,
            bot_fill_capacity: true,
            bot_difficulty: BotDifficulty::Knight,
            cruel_ai: false,
            debug_skip_battles: false,
            shop_enabled: true,
            comeback_after_losses: default_comeback_losses(),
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
    pub fn validated(mut self, content: &Content) -> Result<Self, SettingsError> {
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
                "Cross-era battles off needs a same-era matchup; {} vs {} is cross-era",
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
        self.without_unsupported_shop();
        Ok(self)
    }

    /// Refuses a galaxy the campaign cannot play: a battle with no option its EraLock runs, or (in
    /// multiplayer) only CO-OP options, and no fallback.
    ///
    /// # Errors
    /// Returns [`SettingsError`] naming every such battle.
    pub fn check_coverage(&self, content: &Content, singleplayer: bool) -> Result<(), SettingsError> {
        let Some(galaxy) = content.galaxy(self.galaxy_id.as_str()) else { return Ok(()) };
        // Native maps (cross-era battles off) move every battle onto the era's worlds at the start, so only the CO-OP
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

    /// True when the mod list carries Battlefront+, which the shop does not support.
    #[must_use]
    pub fn runs_battlefront_plus(&self) -> bool {
        self.mods.iter().any(ModEntry::is_battlefront_plus)
    }

    /// True when sides can buy from the shop: the host left it on and the mod list has no Battlefront+.
    #[must_use]
    pub fn shop_is_on(&self) -> bool {
        self.shop_enabled && !self.runs_battlefront_plus()
    }

    /// True when the mod list carries IOI 7.02, which cross-era battles need.
    #[must_use]
    pub fn runs_ioi_702(&self) -> bool {
        self.mods.iter().any(|entry| entry.is_ioi() && entry.version.trim().starts_with("7.02"))
    }

    /// Refuses cross-era battles without IOI 7.02 in the mod list.
    ///
    /// # Errors
    /// Returns a [`SettingsError`] naming the missing mod.
    pub fn check_expanded_maps(&self) -> Result<(), SettingsError> {
        if self.expanded_maps && !self.runs_ioi_702() {
            return Err(SettingsError("Cross-era battles need IOI 7.02 in the mod list".to_owned()));
        }
        Ok(())
    }

    /// Checks value ranges that do not depend on content.
    fn check_fields(&self) -> Result<(), SettingsError> {
        let (min, max) = PLAYER_RANGE;
        if !(min..=max).contains(&self.max_players) || !self.max_players.is_multiple_of(2) {
            return Err(SettingsError(format!("maxPlayers must be an even number from {min} to {max}")));
        }
        if self.comeback_after_losses > MAX_COMEBACK_LOSSES {
            return Err(SettingsError(format!("comebackAfterLosses must be from 0 to {MAX_COMEBACK_LOSSES}")));
        }
        if self.mods.len() > MAX_MODS {
            return Err(SettingsError(format!("At most {MAX_MODS} mods")));
        }
        self.mods.iter().try_for_each(ModEntry::check).map_err(SettingsError)
    }

    /// Turns the shop off when the mod list carries Battlefront+, so the saved flag matches what the shop does.
    pub fn without_unsupported_shop(&mut self) {
        if self.runs_battlefront_plus() {
            self.shop_enabled = false;
        }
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
    fn defaults_are_valid_ids() {
        let settings = Settings::defaults();
        assert_eq!(settings.galaxy_id, gc_content::default_galaxy_id());
        assert_eq!(settings.bot_difficulty.aim_noise_scale(), 3);
    }

    /// Each difficulty sends its own bot aim noise to Kyber.
    #[test]
    fn aim_noise_falls_from_padawan_to_master() {
        let scales = [BotDifficulty::Padawan, BotDifficulty::Knight, BotDifficulty::Master].map(BotDifficulty::aim_noise_scale);
        assert_eq!(scales, [4, 3, 2]);
    }

    /// The same spellings the client's `hasBattlefrontPlus` accepts and refuses.
    #[test]
    fn tells_battlefront_plus_by_name() {
        let named = |name: &str| ModEntry { name: name.to_owned(), version: "1".to_owned(), file_size: None };
        for name in ["PM - Battlefront+ V8", "Battlefront Plus", "BF+", "BFPlus-CompatibilityPatch-20261011", "IOI [BF+ Partition]"] {
            assert!(named(name).is_battlefront_plus(), "{name}");
        }
        for name in ["Battlefront Visuals", "Battlefront Plush Toys", "IOI", "SWBF+", "Café Battlefront"] {
            assert!(!named(name).is_battlefront_plus(), "{name}");
        }
    }

    #[test]
    fn a_battlefront_plus_mod_list_turns_the_shop_off() {
        let mut settings = Settings::defaults();
        assert!(settings.shop_is_on());
        settings.mods = vec![ModEntry { name: "Battlefront Plus".to_owned(), version: "11.1.02a".to_owned(), file_size: None }];
        assert!(!settings.shop_is_on(), "the flag alone cannot bring the shop back");
        settings.without_unsupported_shop();
        assert!(!settings.shop_enabled);
    }

    #[test]
    fn saved_player_caps_snap_into_the_even_range() {
        assert_eq!([1, 2, 7, 40, 64, 70].map(snap_player_cap), [2, 2, 6, 40, 64, 64]);
    }
}
