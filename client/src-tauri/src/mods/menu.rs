// Mod sets Battlefront cannot load its menu (FrontEnd) with: such a game boots straight into each battle map and is
// closed when the battle ends, never parked on or sent back to the menu.

/// True unless a mod in the list is known to crash the menu load. Battlefront+ does (checked 2026-11-27: every menu
/// boot with its parts crashed right after `Levels/Frontend/Collection`, while boots straight into a map played).
pub fn can_load_menu<'a>(mod_names: impl IntoIterator<Item = &'a str>) -> bool {
    !mod_names.into_iter().any(is_battlefront_plus)
}

/// Battlefront+ or one of its own add-ons by name (Battlefront Plus, BF+, BFPlus-…); mirrors the client's
/// `hasBattlefrontPlus`.
fn is_battlefront_plus(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["battlefront", "bf"].iter().any(|stem| {
        lower.match_indices(stem).any(|(at, _)| {
            let starts_word = *stem != "bf" || !lower[..at].chars().next_back().is_some_and(|ch| ch.is_ascii_alphanumeric());
            let rest = &lower[at + stem.len()..];
            let rest = rest.strip_prefix([' ', '_', '-']).unwrap_or(rest);
            let plus = rest.starts_with('+')
                || rest.strip_prefix("plus").is_some_and(|after| !after.starts_with(|ch: char| ch.is_ascii_alphabetic()));
            starts_word && plus
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Battlefront+ under its usual spellings blocks the menu; other mods, including look-alikes, do not.
    #[test]
    fn battlefront_plus_cannot_load_the_menu() {
        for name in ["PM - Battlefront+ V8", "Battlefront Plus", "BF+", "BFPlus-CompatibilityPatch-20261011", "bf_plus"] {
            assert!(!can_load_menu([name]), "{name}");
        }
        for name in ["Battlefront Gameplay Rework - Heroes", "IOI - Instant Online Improvements V702", "Battlefront Plushies", "SBF+ Lights"] {
            assert!(can_load_menu([name]), "{name}");
        }
        assert!(can_load_menu([]));
    }
}
