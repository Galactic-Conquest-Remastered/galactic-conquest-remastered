//! The planner: turns one commander's view into the commands it wants this turn.

use std::collections::BTreeMap;

use gc_content::{Galaxy, Side, Slug};
use gc_domain::{BotDifficulty, CampaignView, Command, ShopItemView, ShopView};
use rand::RngCore;

use crate::goal::Goals;
use crate::jitter::Jitter;
use crate::level::{Lookahead, Profile};
use crate::map::Map;
use crate::pressure;
use crate::search;
use crate::saving::{Basket, Fund, Saving};
use crate::spend::{self, MAX_PURCHASES, Offer, Taste};
use crate::state::{Jump, State};
use crate::tactics;
use crate::allowance::Allowance;
use crate::usable::Usability;
use crate::win_shop::Manner;
use crate::win_shop;
use crate::ShopMind;

/// Heroes category id.
const HEROES: &str = "heroes";
/// First turn on which the AI may buy a ship: the opening turns' credits all go to the shop.
const FIRST_SHIP_TURN: u32 = 5;

/// Everything one side's turn is planned from.
pub(crate) struct Planner<'a> {
    shop: Option<&'a ShopView>,
    galaxy: &'a Galaxy,
    turn: u32,
    map: Map,
    state: State,
    goals: Goals,
    profile: Profile,
    pressure: f64,
    enemy: f64,
    enemy_shop: Option<&'a ShopView>,
    mind: ShopMind,
    max_buys: usize,
    spent: BTreeMap<Slug, u64>,
    /// Expected credits per turn (see `income`), which sets how dear a target a saver may save for.
    income: f64,
    /// The hero fund a saving level keeps on top (see `saving`).
    fund: Option<Fund>,
    /// Credits the side has earned since the start, which fill the fund.
    earned: u64,
    /// Shop focus in place of the level's, when set.
    focus: Option<f64>,
    /// Saving reach in turns of income in place of the usual, when set.
    reach: Option<f64>,
}

impl<'a> Planner<'a> {
    /// A planner for `side` at `level`, reading its commander view; it knows nothing of the opponent's stock until
    /// [`Planner::knowing`].
    pub(crate) fn new(view: &'a CampaignView, side: Side, level: BotDifficulty) -> Self {
        let map = Map::new(view, side);
        let state = State::new(view, &map);
        let profile = Profile::new(level);
        let goals = Goals::new(&map, &state, side, profile.awareness());
        let pressure = pressure::pressure(&view.history, side);
        // The cruel AI earns its level's factor on every credit, so it may buy that many times the usual rows.
        let max_buys = MAX_PURCHASES * if view.settings.cruel_ai { usize::try_from(level.cruel_factor()).unwrap_or(1) } else { 1 };
        Planner { shop: view.shop.as_ref(), galaxy: &view.galaxy, turn: view.turn, map, state, goals, profile, pressure, enemy: 0.0, enemy_shop: None, mind: ShopMind::Weighted, max_buys, spent: BTreeMap::new(), income: 0.0, fund: None, earned: 0, focus: None, reach: None }
    }

    /// The planner told the credits the side has spent on each shop row over the campaign, which set its upgrade
    /// allowance (see `allowance`).
    pub(crate) fn spending(self, spent: BTreeMap<Slug, u64>) -> Self {
        Planner { spent, ..self }
    }

    /// The planner told the side's expected credits per turn.
    pub(crate) fn earning(self, income: f64) -> Self {
        Planner { income, ..self }
    }

    /// The planner told the opponent's strength, 0 to 1 (see `intel`), and the opponent's shop.
    pub(crate) fn knowing(self, enemy: f64, enemy_shop: Option<&'a ShopView>) -> Self {
        Planner { enemy, enemy_shop, ..self }
    }

    /// The planner keeping a hero `fund` when its level saves, filled from the `earned` credits.
    pub(crate) fn funding(self, fund: Option<Fund>, earned: u64) -> Self {
        Planner { fund, earned, ..self }
    }

    /// The planner saving for targets up to `reach` turns of income in place of the usual, when set.
    pub(crate) fn reaching(self, reach: Option<f64>) -> Self {
        Planner { reach, ..self }
    }

    /// The planner drawing its buys with shop `focus` in place of its level's, when set.
    pub(crate) fn focused(self, focus: Option<f64>) -> Self {
        Planner { focus, ..self }
    }

    /// The planner shopping by `mind`.
    pub(crate) fn shopping_by(self, mind: ShopMind) -> Self {
        Planner { mind, ..self }
    }

    /// The turn's wished commands in order: at most one jump, then shop purchases, then a ship from what is left.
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
    /// threatened worlds) are to let the side use each category, with upgrades held to the side's allowance. A
    /// saving level may keep credits for one target (see `saving`).
    fn shopping(&self, budget: u64, landing: Option<usize>, jitter: &mut Jitter<'_>) -> Basket {
        let Some(shop) = self.shop else { return Basket::default() };
        let spent_on_heroes: u64 = shop
            .items
            .iter()
            .filter_map(|item| match item {
                ShopItemView::Unit { id, category, .. } if category == HEROES => self.spent.get(id).copied(),
                _ => None,
            })
            .sum();
        let balance = self.fund.map_or(0, |fund| fund.balance(self.earned, spent_on_heroes));
        let saving = Saving::new(self.income, self.profile.saves()).with_fund(self.fund, balance).reaching(self.reach);
        let usability = Usability::coming(self.galaxy, &self.map, &self.state, self.goals.side(), landing);
        let allowance = Allowance::new(shop, &self.spent);
        match self.mind {
            ShopMind::Weighted => {
                let taste = Taste { focus: self.focus.unwrap_or(self.profile.focus()), pressure: self.pressure, enemy: self.enemy, max_buys: self.max_buys };
                spend::shopping(shop, &usability, allowance, budget, taste, saving, jitter)
            }
            ShopMind::WinChance => {
                let manner = Manner { focus: self.focus.unwrap_or(self.profile.focus()), max_buys: self.max_buys, saving };
                win_shop::shopping(shop, self.enemy_shop, &usability, allowance, budget, manner, jitter)
            }
        }
    }
}

/// One buy command per offer.
fn buy_items(offers: &[Offer]) -> Vec<Command> {
    offers.iter().map(|offer| Command::BuyItem { item: offer.item().clone() }).collect()
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::{BotDifficulty, CampaignView, Command, Credits};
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
    fn only_a_saving_level_keeps_credits_for_a_target() {
        let view = view_at("classic", Side::A, 10, 5_000);
        for seed in 0..20 {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let padawan = Planner::new(&view, Side::A, BotDifficulty::Padawan).earning(10_000.0);
            assert_eq!(padawan.shopping(5_000, None, &mut Jitter::new(0.0, &mut rng)).kept, 0, "seed {seed}: a spender keeps nothing");
        }
        let kept = (0..20).any(|seed| {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let knight = Planner::new(&view, Side::A, BotDifficulty::Knight).earning(10_000.0);
            knight.shopping(500, None, &mut Jitter::new(0.0, &mut rng)).kept > 0
        });
        assert!(kept, "a knight with a high income saves toward something dearer than 500 on some turn");
    }

    #[test]
    fn the_ai_buys_no_ship_in_the_opening_turns() {
        let opening = view_at("spec-yard", Side::A, FIRST_SHIP_TURN - 1, u64::MAX);
        assert!(Planner::new(&opening, Side::A, BotDifficulty::Master).ship(u64::MAX, None).is_none());
        let later = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, u64::MAX);
        assert!(Planner::new(&later, Side::A, BotDifficulty::Master).ship(u64::MAX, None).is_some());
    }

    #[test]
    fn ships_come_only_from_credits_the_shop_left() {
        // A spender with exactly a ship's price shops first, so it buys no ship whenever the shop takes anything.
        for seed in 0..20 {
            let probe = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, 0);
            let cost = Planner::new(&probe, Side::A, BotDifficulty::Padawan).map.ship_cost();
            let view = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, cost);
            let planner = Planner::new(&view, Side::A, BotDifficulty::Padawan);
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let wishes = planner.purchases(None, &mut Jitter::new(0.0, &mut rng));
            let bought_items = wishes.iter().any(|command| matches!(command, Command::BuyItem { .. }));
            let bought_ship = wishes.iter().any(|command| matches!(command, Command::BuyShip { .. }));
            assert!(bought_items && !bought_ship, "seed {seed}: {wishes:?}");
        }
    }

    #[test]
    fn the_cruel_ai_may_buy_its_income_factor_times_the_usual_rows() {
        let mut view = view_at("classic", Side::B, 1, 0);
        assert_eq!(Planner::new(&view, Side::B, BotDifficulty::Master).max_buys, MAX_PURCHASES);
        view.settings.cruel_ai = true;
        for level in [BotDifficulty::Padawan, BotDifficulty::Knight, BotDifficulty::Master] {
            let expected = MAX_PURCHASES * usize::try_from(level.cruel_factor()).unwrap();
            assert_eq!(Planner::new(&view, Side::B, level).max_buys, expected, "{level:?}");
        }
    }

    #[test]
    fn a_side_with_no_shipyard_buys_no_ship() {
        // classic has capitals and no shipyards: the capital is not a place to buy.
        let view = view_at("classic", Side::B, FIRST_SHIP_TURN, u64::MAX);
        assert!(Planner::new(&view, Side::B, BotDifficulty::Knight).ship(u64::MAX, None).is_none());
    }

    #[test]
    fn a_ship_cooldown_stops_ship_buys() {
        let mut view = view_at("spec-yard", Side::A, FIRST_SHIP_TURN, u64::MAX);
        view.fleets[Side::A].next_ship_turn = Some(view.turn + 2);
        assert!(Planner::new(&view, Side::A, BotDifficulty::Knight).ship(u64::MAX, None).is_none());
    }

    #[test]
    fn a_fresh_campaign_puts_no_pressure_on_the_ai() {
        let view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::B);
        assert!(Planner::new(&view, Side::B, BotDifficulty::Master).pressure.abs() < f64::EPSILON);
    }
}
