//! Per-turn trends for the Campaign tab's History graphs: each side's credits, troops and total upgrade rungs over the campaign.

use gc_content::Side;
use serde::Serialize;

use crate::campaign::Campaign;
use crate::economy::TrendPoint;
use crate::ids::Credits;
use crate::phase::Phase;

/// One side's standing per turn, in columns: index `i` of every list belongs to `turns[i]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendView {
    /// Turn numbers, oldest first; the open planning turn comes last with its live values.
    pub turns: Vec<u32>,
    /// Treasury per turn.
    pub credits: Vec<Credits>,
    /// Reinforcement spawns in stock per turn.
    pub troops: Vec<u32>,
    /// Rungs owned across every upgrade per turn, one line on the graph (user 2026-12-15).
    pub upgrades: Vec<u32>,
}

impl Campaign {
    /// `side`'s trend: its recorded turns plus the open planning turn live; every viewer gets both sides (user 2026-12-15).
    pub(super) fn trend_view(&self, side: Side) -> TrendView {
        let recorded = self.economy(side).trend();
        let live = matches!(self.turn().phase, Phase::Planning { .. })
            .then(|| self.trend_point(side))
            .filter(|point| recorded.last().is_none_or(|last| last.turn < point.turn));
        let points: Vec<&TrendPoint> = recorded.iter().chain(live.as_ref()).collect();
        TrendView {
            turns: points.iter().map(|point| point.turn).collect(),
            credits: points.iter().map(|point| point.credits).collect(),
            troops: points.iter().map(|point| point.troops).collect(),
            upgrades: points
                .iter()
                .map(|point| point.upgrades.values().sum())
                .collect(),
        }
    }
}
