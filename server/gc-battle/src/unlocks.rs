//! Which Battlefront unlock bits a side loses for the gun, attachment, and star-card rungs it lacks.

use std::collections::BTreeSet;

use gc_content::{UnlockTiers, WeaponTiers};
use serde::Serialize;

/// The rungs a side owns that gate its Battlefront unlocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progression {
    /// Gun tier rung (0 is the default class gun).
    pub gun_tier: u32,
    /// Attachment rung (0 is none).
    pub attachment_tier: u32,
    /// Native Battlefront rank the star-unlock rung grants.
    pub card_rank: u32,
}

/// Unlock bits to revoke, sorted: guns above the gun rung, attachment mods past the attachment rung,
/// and star cards whose gate rank (snapped down to a shop rank) is above the owned rank.
#[must_use]
pub fn revoked(progression: Progression, shop_ranks: &[u32], weapons: &WeaponTiers, tiers: &UnlockTiers) -> Vec<u32> {
    let mut out = BTreeSet::new();
    out.extend(weapons.all().filter(|gun| gun.tier > progression.gun_tier).map(|gun| gun.bit));
    for weapon in &tiers.attachments {
        for (index, part) in weapon.mods.iter().enumerate() {
            if u32::try_from(index + 1).unwrap_or(u32::MAX) > progression.attachment_tier {
                out.insert(part.bit);
            }
        }
    }
    out.extend(tiers.cards.iter().filter(|card| snap_rank(card.rank, shop_ranks) > progression.card_rank).map(|card| card.bit));
    out.into_iter().collect()
}

/// The highest shop rank at or below `gate`, else the lowest shop rank, else 0.
#[must_use]
pub fn snap_rank(gate: u32, shop_ranks: &[u32]) -> u32 {
    let mut sorted = shop_ranks.to_vec();
    sorted.sort_unstable();
    sorted.iter().copied().rfind(|rank| *rank <= gate).or_else(|| sorted.first().copied()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use gc_content::{AttachmentMod, Attachments, Gun, StarCard};

    use super::*;

    #[test]
    fn snaps_gate_ranks_down_to_shop_ranks() {
        let ranks = [0, 2, 5, 10];
        assert_eq!(snap_rank(7, &ranks), 5);
        assert_eq!(snap_rank(10, &ranks), 10);
        assert_eq!(snap_rank(1, &[2, 5]), 2, "below every shop rank snaps to the lowest");
        assert_eq!(snap_rank(3, &[]), 0);
    }

    #[test]
    fn revokes_guns_mods_and_cards_above_the_owned_rungs() {
        let weapons = WeaponTiers {
            assault: vec![Gun { bit: 1, tier: 1, name: None }, Gun { bit: 2, tier: 2, name: None }],
            ..WeaponTiers::default()
        };
        let tiers = UnlockTiers {
            cards: vec![StarCard { bit: 30, class: "Assault".into(), rank: 10, name: "c".into(), kind: None }],
            attachments: vec![Attachments {
                weapon: "w".into(),
                weapon_bit: None,
                mods: vec![AttachmentMod { bit: 20, part: "a".into() }, AttachmentMod { bit: 21, part: "b".into() }],
            }],
        };
        let progression = Progression { gun_tier: 1, attachment_tier: 1, card_rank: 5 };
        assert_eq!(revoked(progression, &[0, 5, 10], &weapons, &tiers), vec![2, 21, 30]);
    }
}
