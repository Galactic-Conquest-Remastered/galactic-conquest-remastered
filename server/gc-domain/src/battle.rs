//! Battles: the fight a move started, the battle server's status, and the result Kyber reports.

use std::collections::BTreeMap;

use gc_content::{PerSide, PlanetId, Side};
use serde::{Deserialize, Serialize};

use crate::ids::{PlayerId, ShipId};

/// Which fight is played at a planet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// Ship against ship in orbit (full Supremacy); the winner also takes the planet.
    Orbit,
    /// A ground battle for an enemy world.
    Ground,
}

/// A battle declared by a ship's arrival.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fight {
    /// Where it is fought.
    pub planet: PlanetId,
    /// The arriving side.
    pub attacker: Side,
    /// The arriving ship.
    pub attacker_ship: ShipId,
    /// The defending side.
    pub defender: Side,
    /// Orbit or ground.
    pub stage: Stage,
    /// Kyber level path.
    pub map: String,
    /// Kyber mode id.
    pub mode: String,
}

impl Fight {
    /// True when `side` fights in this battle.
    #[must_use]
    pub fn involves(&self, side: Side) -> bool {
        self.attacker == side || self.defender == side
    }

    /// The other side from `winner`.
    #[must_use]
    pub fn loser(&self, winner: Side) -> Side {
        if winner == self.attacker { self.defender } else { self.attacker }
    }
}

/// Where the battle server stands.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum HostStatus {
    /// Being launched.
    #[default]
    Starting,
    /// Running and joinable.
    Ready {
        /// Kyber server id.
        #[serde(rename = "serverId")]
        server_id: String,
    },
    /// Failed to start.
    Failed {
        /// Why.
        message: String,
    },
}

/// One player's line in a battle report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStat {
    /// The seat.
    pub player: PlayerId,
    /// Kills, when the plugin reports them.
    #[serde(default)]
    pub kills: Option<u32>,
    /// Assists, when reported.
    #[serde(default)]
    pub assists: Option<u32>,
    /// Eliminations.
    pub eliminations: u32,
    /// Deaths.
    pub deaths: u32,
    /// Battlefront score, when reported.
    #[serde(default)]
    pub score: Option<u32>,
    /// Scoreboard placement, when reported (1 is first).
    #[serde(default)]
    pub placement: Option<u32>,
}

impl PlayerStat {
    /// Kills, falling back to eliminations minus assists.
    #[must_use]
    pub fn kills_or_derived(&self) -> u32 {
        self.kills.unwrap_or_else(|| self.eliminations.saturating_sub(self.assists.unwrap_or(0)))
    }
}

/// The result of a battle, as the plugin or the host reports it.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Match length.
    #[serde(default)]
    pub duration_seconds: Option<f64>,
    /// Per-player stats of humans in the match.
    #[serde(default)]
    pub players: Vec<PlayerStat>,
    /// Limited stock that died, per side and item; survivors are not listed.
    #[serde(default)]
    pub used: PerSide<BTreeMap<String, u32>>,
    /// Bot quota that died, per side and item (bots on a side with humans); survivors are not listed.
    #[serde(default)]
    pub bot_used: PerSide<BTreeMap<String, u32>>,
    /// The fight this report settles (the number of fights settled before it); a report for another fight is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fight: Option<u32>,
}

/// One finished battle in the campaign history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// The fight.
    pub fight: Fight,
    /// The winning side.
    pub winner: Side,
    /// Kills per player.
    pub kills: BTreeMap<PlayerId, u32>,
    /// Assists per player.
    pub assists: BTreeMap<PlayerId, u32>,
    /// Eliminations per player.
    pub eliminations: BTreeMap<PlayerId, u32>,
    /// Deaths per player.
    pub deaths: BTreeMap<PlayerId, u32>,
    /// Score per player.
    pub score: BTreeMap<PlayerId, u32>,
    /// Placement per player (1 is first; ties share a place).
    pub placements: BTreeMap<PlayerId, u32>,
    /// Match length.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<f64>,
}

impl Record {
    /// Builds the history row for a finished fight.
    #[must_use]
    pub fn new(fight: Fight, winner: Side, report: &Report) -> Self {
        let placements = placements(&report.players);
        let column = |value: fn(&PlayerStat) -> u32| report.players.iter().map(|row| (row.player, value(row))).collect();
        Record {
            fight,
            winner,
            kills: column(PlayerStat::kills_or_derived),
            assists: column(|row| row.assists.unwrap_or(0)),
            eliminations: column(|row| row.eliminations),
            deaths: column(|row| row.deaths),
            score: column(|row| row.score.unwrap_or(0)),
            placements,
            duration_seconds: report.duration_seconds,
        }
    }
}

/// Scoreboard places: reported placements win; otherwise competition ranking (1, 1, 3) by
/// score, eliminations, and kills descending, deaths ascending, then seat.
#[must_use]
pub fn placements(players: &[PlayerStat]) -> BTreeMap<PlayerId, u32> {
    let key = |row: &PlayerStat| (row.score.unwrap_or(0), row.eliminations, row.kills_or_derived(), row.deaths);
    let mut ranked: Vec<&PlayerStat> = players.iter().collect();
    ranked.sort_by(|a, b| {
        let (ka, kb) = (key(a), key(b));
        kb.0.cmp(&ka.0).then(kb.1.cmp(&ka.1)).then(kb.2.cmp(&ka.2)).then(ka.3.cmp(&kb.3)).then(a.player.cmp(&b.player))
    });
    let mut derived = BTreeMap::new();
    let mut last_rank = 1;
    for (index, row) in ranked.iter().enumerate() {
        let tied = index > 0 && key(ranked[index - 1]) == key(row);
        let rank = if tied { last_rank } else { u32::try_from(index + 1).unwrap_or(u32::MAX) };
        last_rank = rank;
        derived.insert(row.player, rank);
    }
    players.iter().map(|row| (row.player, row.placement.unwrap_or_else(|| derived.get(&row.player).copied().unwrap_or(1)))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stat(player: u32, score: u32, eliminations: u32, deaths: u32) -> PlayerStat {
        PlayerStat { player: PlayerId::new(player), kills: None, assists: None, eliminations, deaths, score: Some(score), placement: None }
    }

    #[test]
    fn ties_share_a_place_and_the_next_place_skips() {
        let places = placements(&[stat(0, 10, 2, 1), stat(1, 10, 2, 1), stat(2, 5, 0, 0)]);
        assert_eq!(places.values().copied().collect::<Vec<_>>(), vec![1, 1, 3]);
    }

    #[test]
    fn reported_placement_overrides_the_derived_one() {
        let mut reported = stat(1, 0, 0, 9);
        reported.placement = Some(1);
        let places = placements(&[stat(0, 99, 9, 0), reported]);
        assert_eq!(places[&PlayerId::new(1)], 1);
    }

    #[test]
    fn kills_default_to_eliminations_minus_assists() {
        let mut row = stat(0, 0, 5, 0);
        row.assists = Some(2);
        assert_eq!(row.kills_or_derived(), 3);
    }
}
