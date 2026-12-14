//! The AI opponent: plans one side's turn as the same commands a human commander would send.
//!
//! It reads its side's commander view plus how stocked the opponent is ([`intel`]: the opponent's stock and
//! recruitment centers, which the user lets it see), and plans in layers, as shipped strategy AIs do:
//! - goals: a stance for the campaign and a target for every ship ([`goal`]);
//! - maps: jump distances, planet worth per side (bonus rows by kind, [`bonus`]), and enemy reach ([`map`], [`state`]);
//! - tactics: every jump scored by what it gains now and how far it brings a ship toward its target ([`tactics`]);
//! - lookahead: master re-ranks its best jumps by playing a few turns of a rules model ([`search`]);
//! - spending: shop rows drawn at random by value per credit and need (response curves, [`curve`]), weighted toward
//!   reinforcements, then a ship from what is left and none in the opening turns ([`spend`], [`plan`]); losing
//!   recent battles makes it buy more stock, more of it reinforcements, never fight less ([`pressure`]), and a
//!   well-stocked opponent makes reinforcements, the dearer and stronger ones most, worth more.
//!
//! [`odds`] is a hand-set battle-odds model from both sides' shops; the self-play ladder decides battles with it, and
//! [`ShopMind::WinChance`] shops by it instead of the weights ([`win_shop`]). Either shop values a row only as much as
//! the coming battles' modes let the side use it ([`usable`]).
//!
//! The shared difficulty (`botDifficulty`) sets the knobs ([`level`]). The planned commands are tried on a copy
//! of the campaign and only accepted ones are returned, always ending with [`Command::ConfirmTurn`].

#[cfg(test)]
mod fixture;
mod allowance;
mod bonus;
mod curve;
mod gain;
mod goal;
mod income;
mod intel;
mod jitter;
mod level;
mod map;
pub mod odds;
mod plan;
mod pressure;
mod saving;
mod search;
mod spend;
mod state;
mod tactics;
pub mod usable;
mod win_shop;

use std::collections::BTreeMap;

use gc_content::{Side, Slug};
use gc_domain::{Actor, BotDifficulty, Campaign, Command, Cx, Viewer};

use crate::plan::Planner;
pub use crate::saving::Fund;

/// The commands for `side`'s whole turn at the campaign's shared difficulty.
pub fn plan_turn(campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
    Opponent::new(campaign.meta().settings.bot_difficulty).plan(campaign, side, cx)
}

/// How a commander picks shop rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ShopMind {
    /// Category weights times need curves, tilted by pressure and the opponent's stock ([`spend`]).
    #[default]
    Weighted,
    /// Win chance per credit under the odds model against the opponent's stock, saving when a buy adds too little
    /// ([`win_shop`]).
    WinChance,
}

/// An AI commander playing at one difficulty level.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Opponent {
    level: BotDifficulty,
    shop: ShopMind,
    fund: Option<Fund>,
    focus: Option<f64>,
    reach: Option<f64>,
}

impl Opponent {
    /// A commander at `level`, shopping by the weights.
    #[must_use]
    pub fn new(level: BotDifficulty) -> Self {
        Opponent { level, shop: ShopMind::Weighted, fund: None, focus: None, reach: None }
    }

    /// The same commander shopping by `shop`.
    #[must_use]
    pub fn with_shop(self, shop: ShopMind) -> Self {
        Opponent { shop, ..self }
    }

    /// The same commander keeping a hero `fund` when its level saves (weighted shop only).
    #[must_use]
    pub fn with_fund(self, fund: Fund) -> Self {
        Opponent { fund: Some(fund), ..self }
    }

    /// The same commander drawing its buys with shop `focus` in place of its level's.
    #[must_use]
    pub fn with_focus(self, focus: f64) -> Self {
        Opponent { focus: Some(focus), ..self }
    }

    /// The same commander saving for targets up to `reach_turns` turns of income (infinite for no bound).
    #[must_use]
    pub fn with_reach(self, reach_turns: f64) -> Self {
        Opponent { reach: Some(reach_turns), ..self }
    }

    /// The commands for `side`'s whole turn: at most one jump, then ship and shop purchases, then confirm.
    pub fn plan(self, campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
        let view = campaign.view(Viewer::Commander(side), cx.now);
        let enemy_view = campaign.view(Viewer::Commander(side.opponent()), cx.now);
        let enemy = intel::strength(&enemy_view, side.opponent());
        let economy = campaign.economy(side);
        let spent: BTreeMap<Slug, u64> = economy.shop().iter().map(|(item, progress)| (item.clone(), progress.spent.get())).collect();
        let earned = (spent.values().sum::<u64>() + economy.credits().get()).saturating_sub(campaign.starting_credits(side));
        let income = income::per_turn(&view, earned, campaign.credit_factor(side));
        let wishes = Planner::new(&view, side, self.level)
            .knowing(enemy, enemy_view.shop.as_ref())
            .spending(spent)
            .earning(income)
            .shopping_by(self.shop)
            .funding(self.fund, earned)
            .focused(self.focus)
            .reaching(self.reach)
            .wishes(cx.rng);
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
