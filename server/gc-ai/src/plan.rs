//! The planner: turns one commander's view into the commands it wants this turn.

use std::collections::BTreeMap;

use gc_content::{Galaxy, Side, Slug};
use gc_domain::{CampaignView, Command, HIGH_AI_INCOME_PERCENT, Hunt, ShopView, TurnRecord};
use rand::RngCore;

use crate::goal::Goals;
use crate::hunt;
use crate::jitter::Jitter;
use crate::map::Map;
use crate::pressure;
use crate::saving::{Basket, Saving};
use crate::spend::{self, MAX_PURCHASES, Offer, Purse, Taste};
use crate::state::{Jump, State};
use crate::allowance::Allowance;
use crate::usable::Usability;
use crate::win_shop::Manner;
use crate::win_shop;
use crate::ShopMind;

/// First turn on which the AI may buy a ship: the opening turns' credits all go to the shop.
const FIRST_SHIP_TURN: u32 = 5;
/// Score jitter in planet-worth units: varies the route a ship takes to its target, so the player cannot read it.
const MOVE_NOISE: f64 = 0.7;
/// The exponent on each shop row's value before the draw: nearly always the best rows, still mixing types.
const SHOP_FOCUS: f64 = 4.0;

/// Everything one side's turn is planned from.
pub(crate) struct Planner<'a> {
    shop: Option<&'a ShopView>,
    galaxy: &'a Galaxy,
    turn: u32,
    map: Map,
    state: State,
    goals: Goals,
    pressure: f64,
    enemy: f64,
    enemy_shop: Option<&'a ShopView>,
    mind: ShopMind,
    max_buys: usize,
    spent: BTreeMap<Slug, u64>,
    /// The side's recent planning phases, from which its troop savings are worked out (see `budget`).
    ledger: &'a [TurnRecord],
    /// Expected credits per turn (see `income`), which sets how dear a target the win-chance shop may save for.
    income: f64,
    /// Shop focus in place of [`SHOP_FOCUS`], when set.
    focus: Option<f64>,
    /// What the side remembered about its invasion targets last turn (see `hunt`).
    memory: Hunt,
}

impl<'a> Planner<'a> {
    /// A planner for `side`, reading its commander view; it knows nothing of the opponent's stock until
    /// [`Planner::knowing`].
    pub(crate) fn new(view: &'a CampaignView, side: Side) -> Self {
        let map = Map::new(view, side);
        let state = State::new(view, &map);
        let goals = Goals::new(&map, &state, side);
        let pressure = pressure::pressure(&view.history, side);
        let max_buys = max_buys(view.settings.ai_income_percent);
        Planner { shop: view.shop.as_ref(), galaxy: &view.galaxy, turn: view.turn, map, state, goals, pressure, enemy: 0.0, enemy_shop: None, mind: ShopMind::Weighted, max_buys, spent: BTreeMap::new(), ledger: &[], income: 0.0, focus: None, memory: Hunt::default() }
    }

    /// The planner told the credits the side has spent on each shop row over the campaign, which set its upgrade
    /// allowance (see `allowance`).
    pub(crate) fn spending(self, spent: BTreeMap<Slug, u64>) -> Self {
        Planner { spent, ..self }
    }

    /// The planner told the side's recent planning phases.
    pub(crate) fn remembering(self, ledger: &'a [TurnRecord]) -> Self {
        Planner { ledger, ..self }
    }

    /// The planner told the side's expected credits per turn.
    pub(crate) fn earning(self, income: f64) -> Self {
        Planner { income, ..self }
    }

    /// The planner told the opponent's strength, 0 to 1 (see `intel`), and the opponent's shop.
    pub(crate) fn knowing(self, enemy: f64, enemy_shop: Option<&'a ShopView>) -> Self {
        Planner { enemy, enemy_shop, ..self }
    }

    /// The planner drawing its buys with shop `focus` in place of [`SHOP_FOCUS`], when set.
    pub(crate) fn focused(self, focus: Option<f64>) -> Self {
        Planner { focus, ..self }
    }

    /// The planner told what the side remembered about its invasion targets.
    pub(crate) fn hunting(self, memory: &Hunt) -> Self {
        Planner { memory: memory.clone(), ..self }
    }

    /// The planner shopping by `mind`.
    pub(crate) fn shopping_by(self, mind: ShopMind) -> Self {
        Planner { mind, ..self }
    }

    /// The turn's wished commands in order: the target memory when it changed, at most one jump, then shop purchases,
    /// then a ship from what is left.
    pub(crate) fn wishes(&self, rng: &mut dyn RngCore) -> Vec<Command> {
        let mut memory = self.memory.clone();
        memory.seed.get_or_insert_with(|| rng.next_u64());
        hunt::assign(&self.map, &self.state, self.goals, &mut memory);
        let mut jitter = Jitter::new(MOVE_NOISE, rng);
        let jump = self.choose_jump(&memory, &mut jitter);
        if let Some(jump) = jump {
            hunt::note_attack(&self.map, &self.state, self.goals.side(), &mut memory, jump);
        }
        let landing = jump.map(|jump| jump.to);
        let order = jump.map(|jump| Command::SetOrder { ship: jump.ship, to: self.map.id(jump.to).clone() });
        let remember = (memory != self.memory).then_some(Command::RememberHunt { hunt: memory });
        remember.into_iter().chain(order).chain(self.purchases(landing, &mut jitter)).collect()
    }

    /// The best jump after scoring and jitter; `None` holds.
    fn choose_jump(&self, memory: &Hunt, jitter: &mut Jitter<'_>) -> Option<Jump> {
        let options = hunt::moves(&self.map, &self.state, self.goals, memory);
        options.into_iter().map(|option| (jitter.shift(option.score), option.jump)).max_by(|a, b| a.0.total_cmp(&b.0)).and_then(|(_, jump)| jump)
    }

    /// Shop purchases first, then a ship from the credits left after the buys and any target's savings: ships are the
    /// AI's last priority.
    fn purchases(&self, landing: Option<usize>, jitter: &mut Jitter<'_>) -> Vec<Command> {
        let credits = self.state.credits(self.goals.side());
        let basket = self.shopping(credits, landing, jitter);
        let left = credits.saturating_sub(basket.picks.iter().map(Offer::price).sum::<u64>() + basket.kept);
        buy_items(&basket.picks).into_iter().chain(self.ship(left, landing)).collect()
    }

    /// A ship purchase when the opening turns are over, `credits` cover one, the fleet has room, no ship cooldown
    /// runs, and a site is free.
    fn ship(&self, credits: u64, landing: Option<usize>) -> Option<Command> {
        let room = self.state.fleet(self.goals.side()).len() < self.map.max_ships();
        if self.turn < FIRST_SHIP_TURN || !room || self.map.ship_cooldown() || credits < self.map.ship_cost() {
            return None;
        }
        let site = spend::build_site(&self.map, &self.state, self.goals, landing)?;
        Some(Command::BuyShip { planet: self.map.id(site).clone() })
    }

    /// The turn's shopping within `budget`, valued by how likely the coming battles (an attack on `landing`, or our
    /// threatened worlds) are to let the side use each category, with upgrades held to the side's allowance. Each
    /// category spends from its own budget (see `budget`); the win-chance shop saves for one target instead (see
    /// `saving`).
    fn shopping(&self, budget: u64, landing: Option<usize>, jitter: &mut Jitter<'_>) -> Basket {
        let Some(shop) = self.shop else { return Basket::default() };
        let usability = Usability::coming(self.galaxy, &self.map, &self.state, self.goals.side(), landing);
        let allowance = Allowance::new(shop, &self.spent);
        let focus = self.focus.unwrap_or(SHOP_FOCUS);
        match self.mind {
            ShopMind::Weighted => {
                let taste = Taste { focus, pressure: self.pressure, enemy: self.enemy, max_buys: self.max_buys };
                let purse = Purse::Budgeted { spent: &self.spent, ledger: self.ledger };
                spend::shopping(shop, &usability, allowance, budget, taste, purse, jitter)
            }
            ShopMind::WinChance => {
                let manner = Manner { focus, max_buys: self.max_buys, saving: Saving::new(self.income) };
                win_shop::shopping(shop, self.enemy_shop, &usability, allowance, budget, manner, jitter)
            }
        }
    }
}

/// Most rows the AI may buy in a turn: from [`HIGH_AI_INCOME_PERCENT`] it may buy that share of the usual rows,
/// rounded down; below it keeps the usual limit.
fn max_buys(income_percent: u32) -> usize {
    let percent = if income_percent >= HIGH_AI_INCOME_PERCENT { income_percent } else { 100 };
    usize::try_from(percent).map_or(MAX_PURCHASES, |percent| MAX_PURCHASES * percent / 100)
}

/// One buy command per offer.
fn buy_items(offers: &[Offer]) -> Vec<Command> {
    offers.iter().map(|offer| Command::BuyItem { item: offer.item().clone() }).collect()
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::{CampaignView, Command, Credits};
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::{FIRST_SHIP_TURN, MAX_PURCHASES, Planner};
    use crate::fixture;
    use crate::jitter::Jitter;

    /// A view of `galaxy` for `side` on turn `turn` with `credits` in its treasury.
    fn view_at(galaxy: &str, side: Side, turn: u32, credits: u64) -> CampaignView {
        let mut view = fixture::view(&fixture::campaign(galaxy, "all-planets"), side);
        view.turn = turn;
        view.treasury[side] = Some(Credits::new(credits));
        view
    }

    #[test]
    fn a_high_income_keeps_credits_for_a_target() {
        let view = view_at("classic", Side::A, 10, 5_000);
        let kept = (0..20).any(|seed| {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let planner = Planner::new(&view, Side::A).earning(10_000.0);
            planner.shopping(500, None, &mut Jitter::new(0.0, &mut rng)).kept > 0
        });
        assert!(kept, "a high income saves toward something dearer than 500 on some turn");
    }

    #[test]
    fn the_ai_buys_no_ship_in_the_opening_turns() {
        let opening = view_at("spec-yard", Side::A, FIRST_SHIP_TURN - 1, u64::MAX);
        assert!(Planner::new(&opening, Side::A).ship(u64::MAX, None).is_none());
        let later = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, u64::MAX);
        assert!(Planner::new(&later, Side::A).ship(u64::MAX, None).is_some());
    }

    #[test]
    fn ships_come_only_from_credits_the_shop_left() {
        // With exactly a ship's price the side shops first, so it buys no ship whenever the shop takes anything.
        for seed in 0..20 {
            let probe = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, 0);
            let cost = Planner::new(&probe, Side::A).map.ship_cost();
            let view = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, cost);
            let planner = Planner::new(&view, Side::A);
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let wishes = planner.purchases(None, &mut Jitter::new(0.0, &mut rng));
            let bought_items = wishes.iter().any(|command| matches!(command, Command::BuyItem { .. }));
            let bought_ship = wishes.iter().any(|command| matches!(command, Command::BuyShip { .. }));
            assert!(bought_items && !bought_ship, "seed {seed}: {wishes:?}");
        }
    }

    #[test]
    fn from_three_and_a_half_times_income_the_ai_may_buy_that_many_more_rows() {
        let mut view = view_at("classic", Side::B, 1, 0);
        for (percent, rows) in [(100, MAX_PURCHASES), (250, MAX_PURCHASES), (300, MAX_PURCHASES), (350, 21), (500, 30)] {
            view.settings.ai_income_percent = percent;
            assert_eq!(Planner::new(&view, Side::B).max_buys, rows, "{percent}%");
        }
    }

    #[test]
    fn a_side_with_no_shipyard_buys_no_ship() {
        // classic has capitals and no shipyards: the capital is not a place to buy.
        let view = view_at("classic", Side::B, FIRST_SHIP_TURN, u64::MAX);
        assert!(Planner::new(&view, Side::B).ship(u64::MAX, None).is_none());
    }

    #[test]
    fn a_ship_cooldown_stops_ship_buys() {
        let mut view = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, u64::MAX);
        view.fleets[Side::A].next_ship_turn = Some(view.turn + 2);
        assert!(Planner::new(&view, Side::A).ship(u64::MAX, None).is_none());
    }

    #[test]
    fn a_fresh_campaign_puts_no_pressure_on_the_ai() {
        let view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::B);
        assert!(Planner::new(&view, Side::B).pressure.abs() < f64::EPSILON);
    }
}
