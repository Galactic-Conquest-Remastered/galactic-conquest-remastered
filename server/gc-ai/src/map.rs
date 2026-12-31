//! The fixed board the planner reasons over: planets, lanes, jump distances, worth per side, and credits.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{CampaignView, WinCondition};

use crate::bonus::{self, Prices};

/// Jump count given to planets that cannot be reached; large enough to lose every distance comparison.
pub(crate) const UNREACHABLE: u32 = 1_000;

/// Worth of any capturable planet: one step toward owning them all.
const BASE_WORTH: f64 = 1.0;
/// Worth a capital adds: the respawn site; the capital rule ends the game on top of this.
const CAPITAL_WORTH: f64 = 2.0;

/// Credits one battle at a planet pays the viewer's side.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Payout {
    /// Paid to an attacker that captures the world.
    pub(crate) win: u64,
    /// Paid to the side that loses the battle.
    pub(crate) loss: u64,
    /// Paid to each side that holds the world as its owner: the capture payout times that side's defence share.
    pub(crate) defend: PerSide<u64>,
}

/// The parts of the board that do not change during a turn.
#[derive(Debug, Clone)]
pub(crate) struct Map {
    index: BTreeMap<PlanetId, usize>,
    ids: Vec<PlanetId>,
    links: Vec<Vec<usize>>,
    hops: Vec<Vec<u32>>,
    capturable: Vec<bool>,
    yards: Vec<bool>,
    worth: PerSide<Vec<f64>>,
    payouts: Vec<Payout>,
    conquests: Vec<u64>,
    capitals: PerSide<Option<usize>>,
    win: WinCondition,
    ship_cost: u64,
    max_ships: usize,
    ship_cooldown: bool,
}

impl Map {
    /// The board as `side`'s commander sees it.
    pub(crate) fn new(view: &CampaignView, side: Side) -> Map {
        let ids: Vec<PlanetId> = view.planets.iter().map(|planet| planet.id.clone()).collect();
        let index: BTreeMap<PlanetId, usize> = ids.iter().cloned().zip(0..).collect();
        let links: Vec<Vec<usize>> = ids
            .iter()
            .map(|id| view.galaxy.neighbors(id.as_str()).into_iter().filter_map(|next| index.get(next).copied()).collect())
            .collect();
        let capitals = PerSide::from_fn(|each| view.galaxy.capital_of(each).and_then(|planet| index.get(planet.id()).copied()));
        let fleet = &view.fleets[side];
        let faction = view.factions[side].id.as_str();
        let defend_shares = PerSide::from_fn(|each| {
            view.settings.gameplay.prices_for(view.factions[each].id.as_str(), Some(view.factions[each.opponent()].id.as_str())).defend_share()
        });
        // Where `side` may buy ships: shipyards that cover its faction, as the server decides. Capitals are not yards.
        let yards = ids
            .iter()
            .map(|id| view.galaxy.planet(id.as_str()).is_some_and(|planet| planet.capturable() && planet.builds_ships_for(faction)))
            .collect();
        Map {
            hops: all_hops(&links),
            capturable: view.planets.iter().map(|planet| planet.capturable).collect(),
            yards,
            worth: PerSide::from_fn(|holder| worths(view, holder, side, &capitals)),
            payouts: view
                .planets
                .iter()
                .map(|planet| Payout {
                    win: planet.attack_win.get(),
                    loss: planet.attack_loss.get(),
                    defend: PerSide::from_fn(|each| held(planet.attack_win.get(), defend_shares[each])),
                })
                .collect(),
            conquests: view.planets.iter().map(|planet| planet.conquer.get()).collect(),
            win: view.settings.win_condition,
            ship_cost: fleet.ship_cost.get(),
            max_ships: usize::try_from(fleet.max_ships).unwrap_or(usize::MAX),
            ship_cooldown: fleet.next_ship_turn.is_some(),
            index,
            ids,
            links,
            capitals,
        }
    }

    /// Every planet index.
    pub(crate) fn planets(&self) -> std::ops::Range<usize> {
        0..self.ids.len()
    }

    /// The index of a planet id.
    pub(crate) fn find(&self, id: &PlanetId) -> Option<usize> {
        self.index.get(id).copied()
    }

    /// The id of a planet index.
    pub(crate) fn id(&self, planet: usize) -> &PlanetId {
        &self.ids[planet]
    }

    /// Planets one jump away.
    pub(crate) fn links(&self, planet: usize) -> &[usize] {
        &self.links[planet]
    }

    /// Fewest jumps between two planets, or [`UNREACHABLE`].
    pub(crate) fn hops(&self, from: usize, to: usize) -> u32 {
        self.hops[from][to]
    }

    /// Fewest jumps from every planet to `to` without entering a `barred` one; [`UNREACHABLE`] where there is no way.
    pub(crate) fn hops_avoiding(&self, to: usize, barred: &[bool]) -> Vec<u32> {
        hops_from(&self.links, to, barred)
    }

    /// The capturable worlds next to a planet, looking through waypoints.
    pub(crate) fn neighboring_worlds(&self, planet: usize) -> Vec<usize> {
        let mut seen = BTreeSet::from([planet]);
        let mut through = vec![planet];
        let mut worlds = Vec::new();
        while let Some(at) = through.pop() {
            for &next in &self.links[at] {
                if seen.insert(next) {
                    if self.capturable[next] { worlds.push(next) } else { through.push(next) }
                }
            }
        }
        worlds
    }

    /// False for waypoints.
    pub(crate) fn capturable(&self, planet: usize) -> bool {
        self.capturable[planet]
    }

    /// True when the commander's side may buy ships here: a shipyard for its faction, never a bare capital.
    pub(crate) fn builds_ships(&self, planet: usize) -> bool {
        self.yards[planet]
    }

    /// What owning the planet is worth to `side`, in planet units; 0 for waypoints.
    pub(crate) fn worth(&self, side: Side, planet: usize) -> f64 {
        self.worth[side][planet]
    }

    /// What `side` taking the planet from the enemy changes: its own gain plus the enemy's loss.
    pub(crate) fn swing(&self, side: Side, planet: usize) -> f64 {
        self.worth(side, planet) + self.worth(side.opponent(), planet)
    }

    /// Credits for taking the planet while it is neutral; 0 once anyone owns it.
    pub(crate) fn conquer(&self, planet: usize) -> u64 {
        self.conquests[planet]
    }

    /// Credits a battle here pays.
    pub(crate) fn payout(&self, planet: usize) -> Payout {
        self.payouts[planet]
    }

    /// A side's capital, if the galaxy has capitals.
    pub(crate) fn capital(&self, side: Side) -> Option<usize> {
        self.capitals[side]
    }

    /// How the campaign is won.
    pub(crate) fn win(&self) -> WinCondition {
        self.win
    }

    /// Credits per ship.
    pub(crate) fn ship_cost(&self) -> u64 {
        self.ship_cost
    }

    /// Ships allowed per side.
    pub(crate) fn max_ships(&self) -> usize {
        self.max_ships
    }

    /// True while a high-income AI's ship cooldown keeps the commander's side from buying a ship this turn.
    pub(crate) fn ship_cooldown(&self) -> bool {
        self.ship_cooldown
    }
}

/// Worth of every planet to `holder`: base, the bonus rows that apply to its faction, and the capital weight.
///
/// Item bonuses are priced from the planning side's own shop; the enemy's shop is hidden, so its item rows
/// take a flat worth. With the shop off they count for nothing.
fn worths(view: &CampaignView, holder: Side, planner: Side, capitals: &PerSide<Option<usize>>) -> Vec<f64> {
    let capital = |index: usize| Side::BOTH.iter().any(|side| capitals[*side] == Some(index));
    let faction = view.factions[holder].id.as_str();
    let shop_on = view.settings.shop_is_on();
    let prices = Prices {
        shop: if holder == planner { view.shop.as_ref() } else { None },
        ship_cost: view.fleets[holder].ship_cost.get(),
    };
    view.planets
        .iter()
        .enumerate()
        .map(|(index, planet)| {
            if !planet.capturable {
                return 0.0;
            }
            let bonuses: f64 = planet
                .bonuses
                .iter()
                .filter(|bonus| bonus.factions().is_none_or(|list| list.iter().any(|slug| slug.as_str() == faction)))
                .filter(|bonus| shop_on || !bonus::needs_shop(bonus))
                .map(|bonus| prices.worth(bonus))
                .sum();
            BASE_WORTH + bonuses + if capital(index) { CAPITAL_WORTH } else { 0.0 }
        })
        .collect()
}

/// Credits holding a world pays: its capture payout times the defence share, rounded to whole credits.
#[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "credit amounts are far below 2^52 and the share is not negative")]
fn held(capture: u64, share: f64) -> u64 {
    (capture as f64 * share.max(0.0)).round() as u64
}

/// Jump distances between every pair of planets, by breadth-first search from each.
fn all_hops(links: &[Vec<usize>]) -> Vec<Vec<u32>> {
    let open = vec![false; links.len()];
    (0..links.len()).map(|start| hops_from(links, start, &open)).collect()
}

/// Jump distances from one planet, never entering a barred one.
fn hops_from(links: &[Vec<usize>], start: usize, barred: &[bool]) -> Vec<u32> {
    let mut hops = vec![UNREACHABLE; links.len()];
    hops[start] = 0;
    let mut queue = VecDeque::from([start]);
    while let Some(at) = queue.pop_front() {
        for &next in &links[at] {
            if hops[next] == UNREACHABLE && !barred[next] {
                hops[next] = hops[at] + 1;
                queue.push_back(next);
            }
        }
    }
    hops
}

#[cfg(test)]
mod tests {
    use gc_content::{Side, Slug};
    use gc_domain::{BonusView, Credits};

    use super::Map;
    use crate::fixture::{at, board};

    #[test]
    fn a_faction_scoped_bonus_is_worth_something_only_to_that_faction() {
        let (_, _, mut view) = board("classic", "all-planets", Side::A);
        let planet = view.planets.iter().position(|row| row.capturable && !row.is_capital).expect("a plain world");
        let own = view.factions[Side::A].id.clone();
        view.planets[planet].bonuses = vec![BonusView::Shipyard { percent: 50, factions: Some(vec![own]) }];
        let map = Map::new(&view, Side::A);
        assert!(map.worth(Side::A, planet) > map.worth(Side::B, planet));
        assert!((map.worth(Side::B, planet) - 1.0).abs() < 1e-9, "the other faction sees a plain world");
        assert!((map.swing(Side::A, planet) - map.worth(Side::A, planet) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn with_the_shop_off_only_credit_and_shipyard_rows_add_worth() {
        let (_, _, mut view) = board("classic", "all-planets", Side::A);
        let planet = view.planets.iter().position(|row| row.capturable && !row.is_capital).expect("a plain world");
        let item = Slug::parse("any-item").expect("a slug");
        let shop_rows = vec![
            BonusView::ShopDiscount { item_id: item.clone(), item_name: String::new(), percent: 50, factions: None },
            BonusView::RecruitmentCenter { item_id: item.clone(), item_name: String::new(), amount: 1, in_percent: false, factions: None },
            BonusView::Grant { item_id: item.clone(), item_name: String::new(), qty: 1, in_packs: false, factions: None },
            BonusView::Unlock { item_id: item, item_name: String::new(), free: true, factions: None },
        ];
        view.settings.shop_enabled = false;
        view.planets[planet].bonuses = shop_rows;
        for side in Side::BOTH {
            let worth = Map::new(&view, Side::A).worth(side, planet);
            assert!((worth - 1.0).abs() < 1e-9, "side {side} sees a plain world, not {worth}");
        }
        view.planets[planet].bonuses.push(BonusView::TradeHub { credits: Credits::new(250), factions: None });
        assert!(Map::new(&view, Side::A).worth(Side::A, planet) > 1.0, "credits still buy ships");
    }

    #[test]
    fn only_shipyards_build_ships_and_a_bare_capital_does_not() {
        // spec-yard has shipyards on a2 and n1 and none on either capital.
        let (map, _, _) = board("spec-yard", "all-planets", Side::A);
        let sites: Vec<usize> = map.planets().filter(|planet| map.builds_ships(*planet)).collect();
        assert_eq!(sites, vec![at(&map, "a2"), at(&map, "n1")]);
        // classic has capitals and no shipyards, so nowhere builds.
        let (classic, _, _) = board("classic", "all-planets", Side::A);
        assert!(classic.capital(Side::A).is_some());
        assert!(classic.planets().all(|planet| !classic.builds_ships(planet)));
    }
}
