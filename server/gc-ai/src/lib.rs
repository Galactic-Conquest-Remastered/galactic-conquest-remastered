//! The AI opponent: plans one side's turn as the same commands a human commander would send.
//!
//! It reads its side's commander view plus how stocked the opponent is ([`intel`]: the opponent's stock and
//! recruitment centers, which the user lets it see), and plans in layers, as shipped strategy AIs do:
//! - goals: a stance for the campaign and a target for every ship ([`goal`]);
//! - maps: jump distances, planet worth per side (bonus rows by kind, [`bonus`]), and enemy reach ([`map`], [`state`]);
//! - invasion targets: each ship draws a world, keeps it, and heads for it without crossing another enemy world; the
//!   draw is weighted and remembers what was tried lately ([`hunt`]);
//! - tactics: every jump scored by what it gains now and how far it brings a ship toward its target ([`tactics`]);
//! - spending: shop rows drawn at random by value per credit and need (response curves, [`curve`]), weighted toward
//!   reinforcements, then a ship from what is left and none in the opening turns ([`spend`], [`plan`]); losing
//!   recent battles makes it buy more stock, more of it reinforcements, never fight less ([`pressure`]), and a
//!   well-stocked opponent makes reinforcements, the dearer and stronger ones most, worth more.
//!
//! [`odds`] is a hand-set battle-odds model from both sides' shops; the self-play reports decide battles with it, and
//! [`ShopMind::WinChance`] shops by it instead of the weights ([`win_shop`]). Either shop values a row only as much as
//! the coming battles' modes let the side use it ([`usable`]).
//!
//! There is one level of play. The planned commands are tried on a copy of the campaign and only accepted ones are
//! returned, always ending with [`Command::ConfirmTurn`].

#[cfg(test)]
mod fixture;
mod allowance;
mod bonus;
mod budget;
mod curve;
mod gain;
mod goal;
mod hunt;
mod income;
mod intel;
mod jitter;
mod map;
pub mod odds;
mod plan;
mod pressure;
mod saving;
mod spend;
mod state;
mod tactics;
pub mod usable;
mod win_shop;

use std::collections::BTreeMap;

use gc_content::{Side, Slug};
use gc_domain::{Actor, Campaign, Command, Cx, Viewer};

use crate::plan::Planner;

/// The commands for `side`'s whole turn.
pub fn plan_turn(campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
    Opponent::default().plan(campaign, side, cx)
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

/// An AI commander; the default one shops by the weights.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Opponent {
    shop: ShopMind,
    focus: Option<f64>,
}

impl Opponent {
    /// The same commander shopping by `shop`.
    #[must_use]
    pub fn with_shop(self, shop: ShopMind) -> Self {
        Opponent { shop, ..self }
    }

    /// The same commander drawing its buys with shop `focus` in place of the usual one.
    #[must_use]
    pub fn with_focus(self, focus: f64) -> Self {
        Opponent { focus: Some(focus), ..self }
    }

    /// The commands for `side`'s whole turn: what it remembers about its targets when that changed, at most one jump,
    /// then ship and shop purchases, then confirm.
    pub fn plan(self, campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
        let view = campaign.view(Viewer::Commander(side), cx.now);
        let enemy_view = campaign.view(Viewer::Commander(side.opponent()), cx.now);
        let enemy = intel::strength(&enemy_view, side.opponent());
        let economy = campaign.economy(side);
        let spent: BTreeMap<Slug, u64> = economy.shop().iter().map(|(item, progress)| (item.clone(), progress.spent.get())).collect();
        let earned = (spent.values().sum::<u64>() + economy.credits().get()).saturating_sub(campaign.starting_credits(side));
        let income = income::per_turn(&view, earned, campaign.credit_percent(side));
        let wishes = Planner::new(&view, side)
            .knowing(enemy, enemy_view.shop.as_ref())
            .spending(spent)
            .remembering(economy.ledger())
            .earning(income)
            .shopping_by(self.shop)
            .focused(self.focus)
            .hunting(campaign.hunt(side))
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
