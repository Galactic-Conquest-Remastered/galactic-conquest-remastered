//! Campaign-long player statistics and the standings they produce.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use gc_content::{PerSide, Side};
use serde::{Deserialize, Serialize};

use crate::battle::{PlayerStat, Record, placements};
use crate::ids::PlayerId;
use crate::roster::{Role, Roster};

/// One player's totals across every battle.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    /// Kills.
    pub kills: u32,
    /// Assists.
    pub assists: u32,
    /// Eliminations.
    pub eliminations: u32,
    /// Deaths.
    pub deaths: u32,
    /// Battlefront score.
    pub score: u32,
    /// Battles played.
    pub battles_played: u32,
    /// Battles won.
    pub battles_won: u32,
    /// Battles lost.
    pub battles_lost: u32,
    /// Sum of scoreboard places.
    pub placement_sum: u32,
    /// Places in play order.
    pub placements: Vec<u32>,
}

impl Score {
    /// Eliminations per death; equals eliminations when there are no deaths.
    #[must_use]
    pub fn kd_ratio(&self) -> f64 {
        if self.deaths == 0 { f64::from(self.eliminations) } else { f64::from(self.eliminations) / f64::from(self.deaths) }
    }

    /// Mean scoreboard place, or `None` before any placed battle.
    #[must_use]
    pub fn average_placement(&self) -> Option<f64> {
        (self.battles_played > 0 && self.placement_sum > 0).then(|| f64::from(self.placement_sum) / f64::from(self.battles_played))
    }
}

/// Every player's totals and the battle history.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    scores: BTreeMap<PlayerId, Score>,
    history: Vec<Record>,
}

/// One player's place in the campaign standings.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    /// Place among every ranked player (1 is best).
    pub rank: u32,
    /// How many players are ranked.
    pub total: u32,
    /// Place within the player's side.
    pub team_rank: u32,
    /// Players on that side.
    pub team_size: u32,
}

impl Stats {
    /// A player's totals (zero for unknown players).
    #[must_use]
    pub fn score(&self, player: PlayerId) -> Score {
        self.scores.get(&player).cloned().unwrap_or_default()
    }

    /// Every finished battle.
    #[must_use]
    pub fn history(&self) -> &[Record] {
        &self.history
    }

    /// Starts a zero entry for a new player.
    pub fn add_player(&mut self, player: PlayerId) {
        self.scores.insert(player, Score::default());
    }

    /// Drops a departed player's totals.
    pub fn remove_player(&mut self, player: PlayerId) {
        self.scores.remove(&player);
    }

    /// Adds one battle's per-player lines; `winner` decides wins and losses for players on a side. A seat listed
    /// twice adds its combat totals from every row but counts the battle, its placement, and the result once.
    pub fn add_battle(&mut self, players: &[PlayerStat], winner: Side, roster: &Roster) {
        let places = placements(players);
        let mut counted = std::collections::BTreeSet::new();
        for row in players {
            let entry = self.scores.entry(row.player).or_default();
            let place = places.get(&row.player).copied().unwrap_or(1);
            entry.kills = entry.kills.saturating_add(row.kills_or_derived());
            entry.assists = entry.assists.saturating_add(row.assists.unwrap_or(0));
            entry.eliminations = entry.eliminations.saturating_add(row.eliminations);
            entry.deaths = entry.deaths.saturating_add(row.deaths);
            entry.score = entry.score.saturating_add(row.score.unwrap_or(0));
            if !counted.insert(row.player) {
                continue;
            }
            entry.battles_played = entry.battles_played.saturating_add(1);
            entry.placement_sum = entry.placement_sum.saturating_add(place);
            entry.placements.push(place);
            match roster.get(row.player).and_then(|player| player.side) {
                Some(side) if side == winner => entry.battles_won = entry.battles_won.saturating_add(1),
                Some(_) => entry.battles_lost = entry.battles_lost.saturating_add(1),
                None => {}
            }
        }
    }

    /// Appends a finished battle.
    pub fn record(&mut self, record: Record) {
        self.history.push(record);
    }

    /// Standings of every sided player: score, then having played, average place, eliminations,
    /// K/D, fewer deaths, name, and seat.
    #[must_use]
    pub fn standings(&self, roster: &Roster) -> BTreeMap<PlayerId, Standing> {
        let mut rows: Vec<(PlayerId, &str, Side, Score)> = roster
            .iter()
            .filter(|(_, player)| player.role == Role::Player)
            .filter_map(|(id, player)| player.side.map(|side| (id, player.name.as_str(), side, self.score(id))))
            .collect();
        rows.sort_by(|a, b| compare(&a.3, &b.3).then_with(|| a.1.cmp(b.1)).then(a.0.cmp(&b.0)));
        let team_size = PerSide::from_fn(|side| count(rows.iter().filter(|row| row.2 == side)));
        let total = count(rows.iter());
        let mut team_order = PerSide::new(0, 0);
        let mut out = BTreeMap::new();
        for (index, (id, _, side, _)) in rows.iter().enumerate() {
            team_order[*side] += 1;
            let rank = u32::try_from(index + 1).unwrap_or(u32::MAX);
            out.insert(*id, Standing { rank, total, team_rank: team_order[*side], team_size: team_size[*side] });
        }
        out
    }
}

/// Counts items as a `u32`.
fn count<T>(items: impl Iterator<Item = T>) -> u32 {
    u32::try_from(items.count()).unwrap_or(u32::MAX)
}

/// Orders two totals best first.
fn compare(a: &Score, b: &Score) -> Ordering {
    b.score
        .cmp(&a.score)
        .then_with(|| (b.battles_played > 0).cmp(&(a.battles_played > 0)))
        .then_with(|| match (a.average_placement(), b.average_placement()) {
            (Some(x), Some(y)) => x.total_cmp(&y),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        })
        .then_with(|| b.eliminations.cmp(&a.eliminations))
        .then_with(|| b.kd_ratio().total_cmp(&a.kd_ratio()))
        .then_with(|| a.deaths.cmp(&b.deaths))
}
