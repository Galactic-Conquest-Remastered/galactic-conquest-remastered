//! The AI opponent: plans one side's turn as the same commands a human commander would send.
//!
//! It reads only its side's commander view (the AI plays fair at every level) and plans in layers, as shipped
//! strategy AIs do:
//! - goals: a stance for the campaign and a target for every ship ([`goal`]);
//! - maps: jump distances, planet worth per side (bonus rows by kind, [`bonus`]), and enemy reach ([`map`], [`state`]);
//! - tactics: every jump scored by what it gains now and how far it brings a ship toward its target ([`tactics`]);
//! - lookahead: master re-ranks its best jumps by playing a few turns of a rules model ([`search`]);
//! - spending: ships and shop rows by value per credit ([`spend`]); losing recent battles makes it buy more
//!   stock, never fight less ([`pressure`]).
//!
//! The shared difficulty (`botDifficulty`) sets the knobs ([`level`]). The planned commands are tried on a copy
//! of the campaign and only accepted ones are returned, always ending with [`Command::ConfirmTurn`].

#[cfg(test)]
mod fixture;
mod bonus;
mod gain;
mod goal;
mod jitter;
mod level;
mod map;
mod plan;
mod pressure;
mod search;
mod spend;
mod state;
mod tactics;

use gc_content::Side;
use gc_domain::{Actor, BotDifficulty, Campaign, Command, Cx, Viewer};

use crate::plan::Planner;

/// The commands for `side`'s whole turn at the campaign's shared difficulty.
pub fn plan_turn(campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
    Opponent::new(campaign.meta().settings.bot_difficulty).plan(campaign, side, cx)
}

/// An AI commander playing at one difficulty level.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Opponent {
    level: BotDifficulty,
}

impl Opponent {
    /// A commander at `level`.
    #[must_use]
    pub fn new(level: BotDifficulty) -> Self {
        Opponent { level }
    }

    /// The commands for `side`'s whole turn: at most one jump, then ship and shop purchases, then confirm.
    pub fn plan(self, campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
        let view = campaign.view(Viewer::Commander(side), cx.now);
        let wishes = Planner::new(&view, side, self.level).wishes(cx.rng);
        accepted(campaign, side, wishes, cx)
    }
}

/// The wished commands the rules accept when applied in order to a copy of the campaign, then confirm.
fn accepted(campaign: &Campaign, side: Side, wishes: Vec<Command>, cx: &mut Cx<'_>) -> Vec<Command> {
    let mut draft = campaign.clone();
    let mut commands = Vec::new();
    for wish in wishes {
        if draft.handle(Actor::Ai(side), wish.clone(), cx).is_ok() {
            commands.push(wish);
        }
    }
    commands.push(Command::ConfirmTurn);
    commands
}
