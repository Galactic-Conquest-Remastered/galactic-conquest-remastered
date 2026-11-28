//! The planner: turns one commander's view into the commands it wants this turn.

use gc_content::Side;
use gc_domain::{BotDifficulty, CampaignView, Command, ShopView};
use rand::RngCore;

use crate::goal::Goals;
use crate::jitter::Jitter;
use crate::level::{Lookahead, Profile, Thrift};
use crate::map::Map;
use crate::pressure;
use crate::search;
use crate::spend::{self, Offer};
use crate::state::{Jump, State};
use crate::tactics;

/// Everything one side's turn is planned from.
pub(crate) struct Planner<'a> {
    shop: Option<&'a ShopView>,
    map: Map,
    state: State,
    goals: Goals,
    profile: Profile,
    pressure: f64,
}

impl<'a> Planner<'a> {
    /// A planner for `side` at `level`, reading only its commander view.
    pub(crate) fn new(view: &'a CampaignView, side: Side, level: BotDifficulty) -> Self {
        let map = Map::new(view, side);
        let state = State::new(view, &map);
        let profile = Profile::new(level);
        let goals = Goals::new(&map, &state, side, profile.awareness());
        let pressure = pressure::pressure(&view.history, side);
        Planner { shop: view.shop.as_ref(), map, state, goals, profile, pressure }
    }

    /// The turn's wished commands in order: at most one jump, then ship and shop purchases.
    pub(crate) fn wishes(&self, rng: &mut dyn RngCore) -> Vec<Command> {
        let mut jitter = Jitter::new(self.profile.noise(), rng);
        let jump = self.choose_jump(&mut jitter);
        let landing = jump.map(|jump| jump.to);
        let order = jump.map(|jump| Command::SetOrder { ship: jump.ship, to: self.map.id(jump.to).clone() });
        order.into_iter().chain(self.purchases(landing, &mut jitter)).collect()
    }

    /// The best jump after scoring, lookahead, and jitter; `None` holds.
    fn choose_jump(&self, jitter: &mut Jitter<'_>) -> Option<Jump> {
        let ranked = tactics::ranked(&self.map, &self.state, self.goals);
        let options = match self.profile.lookahead() {
            Lookahead::None => ranked,
            Lookahead::Turns(turns) => search::rerank(&self.map, &self.state, self.goals.side(), &ranked, turns),
        };
        options.into_iter().map(|option| (jitter.shift(option.score), option.jump)).max_by(|a, b| a.0.total_cmp(&b.0)).and_then(|(_, jump)| jump)
    }

    /// Ship and shop purchases in the order the profile's thrift prefers.
    fn purchases(&self, landing: Option<usize>, jitter: &mut Jitter<'_>) -> Vec<Command> {
        let credits = self.state.credits(self.goals.side());
        match self.profile.thrift() {
            Thrift::Spender => {
                let items = self.shopping(credits, jitter);
                let left = credits.saturating_sub(items.iter().map(Offer::price).sum());
                buy_items(&items).into_iter().chain(self.ship(left, landing)).collect()
            }
            Thrift::Saver => {
                let ship = self.ship(credits, landing);
                let left = credits.saturating_sub(if ship.is_some() { self.map.ship_cost() } else { 0 });
                let budget = self.shop_budget(left, ship.is_some(), landing);
                ship.into_iter().chain(buy_items(&self.shopping(budget, jitter))).collect()
            }
        }
    }

    /// A saver's shop budget from `left` credits. It keeps a ship reserve and shops when a battle is near. Losing
    /// battles (pressure) shrinks the reserve and stocks up ahead of fights, so a strong player meets more stock.
    fn shop_budget(&self, left: u64, building: bool, landing: Option<usize>) -> u64 {
        let reserve = share(self.reserve(building), 1.0 - self.pressure);
        let spare = left.saturating_sub(reserve);
        if spend::battle_near(&self.map, &self.state, self.goals, landing) { spare } else { share(spare, self.pressure) }
    }

    /// Credits kept back toward the next ship while the fleet is below its cap, the side holds a shipyard,
    /// and no ship cooldown runs.
    fn reserve(&self, building: bool) -> u64 {
        let side = self.goals.side();
        let ships = self.state.fleet(side).len() + usize::from(building);
        let can_build = !self.map.ship_cooldown() && spend::holds_a_yard(&self.map, &self.state, side);
        if can_build && ships < self.map.max_ships() { self.map.ship_cost() } else { 0 }
    }

    /// A ship purchase when `credits` cover one, the fleet has room, no ship cooldown runs, and a site is free.
    fn ship(&self, credits: u64, landing: Option<usize>) -> Option<Command> {
        let room = self.state.fleet(self.goals.side()).len() < self.map.max_ships();
        if !room || self.map.ship_cooldown() || credits < self.map.ship_cost() {
            return None;
        }
        let site = spend::build_site(&self.map, &self.state, self.goals, landing)?;
        Some(Command::BuyShip { planet: self.map.id(site).clone() })
    }

    /// Shop rows to buy within `budget`.
    fn shopping(&self, budget: u64, jitter: &mut Jitter<'_>) -> Vec<Offer> {
        self.shop.map(|shop| spend::shopping(shop, budget, jitter)).unwrap_or_default()
    }
}

/// `fraction` (0 to 1) of `credits`, rounded down.
#[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "credit amounts are far below 2^52 and the fraction is clamped to 0..1")]
fn share(credits: u64, fraction: f64) -> u64 {
    (credits as f64 * fraction.clamp(0.0, 1.0)) as u64
}

/// One buy command per offer.
fn buy_items(offers: &[Offer]) -> Vec<Command> {
    offers.iter().map(|offer| Command::BuyItem { item: offer.item().clone() }).collect()
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::BotDifficulty;

    use super::Planner;
    use crate::fixture;

    #[test]
    fn losing_battles_raise_a_savers_shop_budget_to_everything_it_has() {
        let view = fixture::view(&fixture::campaign("full-galaxy-large", "all-planets"), Side::B);
        let mut planner = Planner::new(&view, Side::B, BotDifficulty::Knight);
        let calm = planner.shop_budget(5_000, false, None);
        planner.pressure = 1.0;
        let pressed = planner.shop_budget(5_000, false, None);
        assert!(calm < pressed, "calm {calm} < pressed {pressed}");
        assert_eq!(pressed, 5_000);
    }

    #[test]
    fn a_side_with_no_shipyard_keeps_no_ship_reserve_and_buys_no_ship() {
        // classic has capitals and no shipyards: the capital is not a place to buy, so credits all go to the shop.
        let view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::B);
        let planner = Planner::new(&view, Side::B, BotDifficulty::Knight);
        assert_eq!(planner.reserve(false), 0);
        assert!(planner.ship(u64::MAX, None).is_none());
    }

    #[test]
    fn a_side_holding_a_shipyard_keeps_a_ship_reserve() {
        let view = fixture::view(&fixture::campaign("spec-yard", "all-planets"), Side::A);
        let planner = Planner::new(&view, Side::A, BotDifficulty::Knight);
        assert_eq!(planner.reserve(false), planner.map.ship_cost());
        assert!(planner.ship(u64::MAX, None).is_some());
    }

    #[test]
    fn a_ship_cooldown_stops_ship_buys_and_the_ship_reserve() {
        let mut view = fixture::view(&fixture::campaign("spec-yard", "all-planets"), Side::A);
        view.fleets[Side::A].next_ship_turn = Some(view.turn + 2);
        let planner = Planner::new(&view, Side::A, BotDifficulty::Knight);
        assert!(planner.ship(u64::MAX, None).is_none());
        assert_eq!(planner.reserve(false), 0);
    }

    #[test]
    fn a_fresh_campaign_puts_no_pressure_on_the_ai() {
        let view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::B);
        assert!(Planner::new(&view, Side::B, BotDifficulty::Master).pressure.abs() < f64::EPSILON);
    }
}
