//! Invasion targets: each ship draws a world, keeps it until it is resolved, and heads for it.
//!
//! A route may not cross one of the enemy's worlds before its target, which would be a battle of its own on the way;
//! a world with no other route is not drawn. Neutral worlds and enemy ships do not close a route.
//!
//! A world's draw weight is `value^k × (1 + a × support²) × recency`: the planner's value for it, flattened; how much
//! of its neighborhood the side already holds, so pockets inside its territory come first; and nothing while it was
//! chosen or attacked within the last draws, so the side does not throw ships at one world over and over.

use std::cmp::Ordering;

use gc_content::{PlanetId, Side};
use gc_domain::Hunt;
use rand::SeedableRng;
use rand::seq::SliceRandom;
use rand_chacha::ChaCha8Rng;

use crate::gain;
use crate::goal::Goals;
use crate::jitter::Jitter;
use crate::map::{Map, UNREACHABLE};
use crate::state::{Hull, Jump, State};
use crate::tactics::{self, Scored};

/// Jumps from the ship within which worlds enter its draw; junctions count.
const RADIUS: u32 = 5;
/// Fewest worlds a draw chooses between while that many are left; the radius widens to reach them.
const MIN_CANDIDATES: usize = 3;
/// `a`: how strongly owned neighbors pull a world into the draw.
const SUPPORT_WEIGHT: f64 = 4.0;
/// `k`: how closely the draw follows the planner's value; 0 ignores it, 1 is proportional.
const VALUE_EXPONENT: f64 = 0.2;
/// Draws a chosen world is left out for, per ship, since each ship adds its own draws.
const BLOCK_PER_SHIP: u32 = 2;
/// Draws a world then takes to climb back to its full weight.
const RECOVERY_DRAWS: u32 = 3;
/// Keeps the stream that orders waiting ships apart from the stream that draws their targets.
const ORDER_STREAM: u64 = 1 << 63;

/// Releases targets that are resolved (taken by us, or their ship destroyed) and draws one for every ship without one.
pub(crate) fn assign(map: &Map, state: &State, goals: Goals, memory: &mut Hunt) {
    let side = goals.side();
    let fleet = state.fleet(side);
    memory.targets.retain(|ship, planet| {
        let Some(hull) = fleet.iter().find(|hull| hull.id() == *ship) else { return false };
        map.find(planet).is_some_and(|at| state.owner(at) != Some(side) && reachable(map, state, side, hull.at(), at))
    });
    let mut waiting: Vec<Hull> = fleet.iter().filter(|hull| !memory.targets.contains_key(&hull.id())).copied().collect();
    waiting.shuffle(&mut stream(memory, ORDER_STREAM));
    for hull in waiting {
        let Some(target) = draw(map, state, goals, memory, hull) else { continue };
        memory.draws += 1;
        memory.chosen.insert(map.id(target).clone(), memory.draws);
        memory.targets.insert(hull.id(), map.id(target).clone());
    }
}

/// The moves the side picks from, best first: a move that wins the campaign, else a strike on an enemy ship that
/// threatens our worlds, else a move that brings a ship toward its target. Holds only when there is no such move.
pub(crate) fn moves(map: &Map, state: &State, goals: Goals, memory: &Hunt) -> Vec<Scored> {
    let side = goals.side();
    let jumps = state.jumps(map, side);
    let winning: Vec<Scored> = jumps
        .iter()
        .filter(|jump| map.capturable(jump.to) && gain::decisive(map, state, side, jump.to) > 0.0)
        .map(|jump| Scored { jump: Some(*jump), score: goals.value(map, state, jump.to) })
        .collect();
    let mut options = if winning.is_empty() { heading_moves(map, state, goals, memory, &jumps) } else { winning };
    if options.is_empty() {
        options.push(Scored { jump: None, score: 0.0 });
    }
    tactics::sort_best_first(&mut options);
    options
}

/// Remembers an attack the side is about to make, so that world is left alone for a while afterwards.
pub(crate) fn note_attack(map: &Map, state: &State, side: Side, memory: &mut Hunt, jump: Jump) {
    if map.capturable(jump.to) && hostile(map, state, side, jump.to) {
        memory.chosen.insert(map.id(jump.to).clone(), memory.draws);
    }
}

/// Urgent strikes on an enemy ship that can reach our worlds, never at a barred one; with none, the jumps that close
/// on a ship's heading by a route that crosses none of the enemy's worlds. Each is scored.
fn heading_moves(map: &Map, state: &State, goals: Goals, memory: &Hunt, jumps: &[Jump]) -> Vec<Scored> {
    let side = goals.side();
    let barred = barred(map, state, side, memory);
    let urgent: Vec<Scored> = jumps
        .iter()
        .filter(|jump| !barred[jump.to])
        .filter(|jump| state.ship_at(side.opponent(), jump.to) && goals.exposed(map, state, jump.to) > 0.0)
        .map(|jump| Scored { jump: Some(*jump), score: goals.value(map, state, jump.to) })
        .collect();
    if !urgent.is_empty() {
        return urgent;
    }
    jumps
        .iter()
        .filter_map(|jump| {
            let hull = state.fleet(side).iter().find(|hull| hull.id() == jump.ship)?;
            let to = heading(map, state, goals, memory, &barred, *hull)?;
            let progress = progress(&clear_hops(map, state, side, to), *jump);
            if progress <= 0.0 {
                return None;
            }
            let pull = if to == jump.to { 0.0 } else { tactics::pull(goals.value(map, state, to), progress) };
            Some(Scored { jump: Some(*jump), score: goals.value(map, state, jump.to) + pull })
        })
        .collect()
}

/// Where a ship is going: its drawn target, else the backup for a ship with no world left to draw.
fn heading(map: &Map, state: &State, goals: Goals, memory: &Hunt, barred: &[bool], hull: Hull) -> Option<usize> {
    match memory.targets.get(&hull.id()) {
        Some(planet) => map.find(planet),
        None => backup(map, state, goals, memory, barred, hull),
    }
}

/// For a spare ship: the enemy ship that most threatens our worlds, unless another ship has its world; else our own
/// world nearest another ship's target, to follow up if that attack fails.
fn backup(map: &Map, state: &State, goals: Goals, memory: &Hunt, barred: &[bool], hull: Hull) -> Option<usize> {
    let side = goals.side();
    let threat = state
        .fleet(side.opponent())
        .iter()
        .map(|enemy| (goals.exposed(map, state, enemy.at()), enemy.at()))
        .filter(|(exposed, at)| *exposed > 0.0 && !claimed(map, memory, *at) && !barred[*at] && reachable(map, state, side, hull.at(), *at))
        .max_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((_, at)) = threat {
        return Some(at);
    }
    let target = memory.targets.values().find_map(|planet| map.find(planet))?;
    map.planets().filter(|planet| state.owner(*planet) == Some(side) && reachable(map, state, side, hull.at(), *planet)).min_by_key(|planet| map.hops(*planet, target))
}

/// Jumps closed toward `to` along a route counted in `hops`; 0 for a jump on no such route.
fn progress(hops: &[u32], jump: Jump) -> f64 {
    let (from, next) = (hops[jump.from], hops[jump.to]);
    if from >= UNREACHABLE || next >= UNREACHABLE {
        return 0.0;
    }
    f64::from(from) - f64::from(next)
}

/// Jumps from every planet to `to` without crossing an enemy world on the way; [`UNREACHABLE`] where there is no such
/// route.
fn clear_hops(map: &Map, state: &State, side: Side, to: usize) -> Vec<u32> {
    let closed: Vec<bool> = map.planets().map(|planet| enemy_world(map, state, side, planet) && !state.ship_at(side, planet)).collect();
    map.hops_avoiding(to, &closed)
}

/// True when a ship at `from` has a route to `to` that crosses no enemy world.
fn reachable(map: &Map, state: &State, side: Side, from: usize, to: usize) -> bool {
    clear_hops(map, state, side, to)[from] < UNREACHABLE
}

/// Worlds not to strike at yet: ones it would take a battle to enter that were chosen or attacked too recently, and
/// that no ship is being sent to now.
fn barred(map: &Map, state: &State, side: Side, memory: &Hunt) -> Vec<bool> {
    let block = block(state, side);
    map.planets()
        .map(|planet| hostile(map, state, side, planet) && !claimed(map, memory, planet) && recency(memory, map.id(planet), memory.draws + 1, block) <= 0.0)
        .collect()
}

/// A weighted draw of the next target for `hull` among the worlds nobody on our side has claimed; when recency rules
/// every one out, the one chosen longest ago.
fn draw(map: &Map, state: &State, goals: Goals, memory: &Hunt, hull: Hull) -> Option<usize> {
    let side = goals.side();
    let open: Vec<(usize, u32)> = map
        .planets()
        .filter(|planet| map.capturable(*planet) && state.owner(*planet) != Some(side) && !claimed(map, memory, *planet))
        .map(|planet| (planet, clear_hops(map, state, side, planet)[hull.at()]))
        .filter(|(_, hops)| *hops < UNREACHABLE)
        .collect();
    let mut distances: Vec<u32> = open.iter().map(|(_, hops)| *hops).collect();
    distances.sort_unstable();
    let reach = (*distances.get(MIN_CANDIDATES.min(distances.len()).checked_sub(1)?)?).max(RADIUS);
    let candidates: Vec<usize> = open.into_iter().filter(|(_, hops)| *hops <= reach).map(|(planet, _)| planet).collect();
    let block = block(state, side);
    let weights: Vec<f64> = candidates.iter().map(|planet| weight(map, state, goals, memory, *planet, block)).collect();
    let mut rng = stream(memory, 0);
    match Jitter::new(0.0, &mut rng).draw(&weights) {
        Some(index) => Some(candidates[index]),
        None => candidates.into_iter().min_by(|a, b| age_order(memory, map.id(*a), map.id(*b))),
    }
}

/// One world's draw weight at the next draw.
fn weight(map: &Map, state: &State, goals: Goals, memory: &Hunt, planet: usize, block: u32) -> f64 {
    let value = goals.value(map, state, planet).max(0.0).powf(VALUE_EXPONENT);
    let support = support(map, state, goals.side(), planet);
    value * (1.0 + SUPPORT_WEIGHT * support * support) * recency(memory, map.id(planet), memory.draws + 1, block)
}

/// The share of a world's neighboring worlds the side owns, looking through junctions.
fn support(map: &Map, state: &State, side: Side, planet: usize) -> f64 {
    let neighbors = map.neighboring_worlds(planet);
    let owned = neighbors.iter().filter(|next| state.owner(**next) == Some(side)).count();
    let share = |count: usize| f64::from(u32::try_from(count).unwrap_or(u32::MAX));
    if neighbors.is_empty() { 0.0 } else { share(owned) / share(neighbors.len()) }
}

/// From 0 while a world is blocked up to 1: `draw` is the draw being made, and age 1 is the first after the choice.
fn recency(memory: &Hunt, planet: &PlanetId, draw: u32, block: u32) -> f64 {
    let Some(chosen) = memory.chosen.get(planet) else { return 1.0 };
    let past = draw.saturating_sub(*chosen).saturating_sub(block);
    (f64::from(past) / f64::from(RECOVERY_DRAWS)).min(1.0)
}

/// Draws a chosen world is blocked for with this many ships out.
fn block(state: &State, side: Side) -> u32 {
    BLOCK_PER_SHIP * u32::try_from(state.fleet(side).len()).unwrap_or(u32::MAX).max(1)
}

/// Orders worlds by how long ago they were chosen, never chosen first.
fn age_order(memory: &Hunt, a: &PlanetId, b: &PlanetId) -> Ordering {
    memory.chosen.get(a).cmp(&memory.chosen.get(b))
}

/// True when one of the side's ships is already going to the planet.
fn claimed(map: &Map, memory: &Hunt, planet: usize) -> bool {
    memory.targets.values().any(|target| target == map.id(planet))
}

/// True when entering the planet means a battle.
fn hostile(map: &Map, state: &State, side: Side, planet: usize) -> bool {
    state.ship_at(side.opponent(), planet) || enemy_world(map, state, side, planet)
}

/// True when the enemy holds the planet.
fn enemy_world(map: &Map, state: &State, side: Side, planet: usize) -> bool {
    map.capturable(planet) && state.owner(planet) == Some(side.opponent())
}

/// The random stream of the next draw: the saved seed and draw count, so a reload draws the same.
fn stream(memory: &Hunt, salt: u64) -> ChaCha8Rng {
    let draw = u64::from(memory.draws + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    ChaCha8Rng::seed_from_u64(memory.seed.unwrap_or_default() ^ draw ^ salt)
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::{Actor, Campaign, Cx, Hunt};
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::{assign, block, draw, moves, note_attack, recency, weight};
    use crate::fixture::{at, board, campaign, clone_wars, content};
    use crate::goal::Goals;
    use crate::map::Map;
    use crate::state::State;

    fn goals(map: &Map, state: &State, side: Side) -> Goals {
        Goals::new(map, state, side)
    }

    fn seeded(seed: u64) -> Hunt {
        Hunt { seed: Some(seed), ..Hunt::default() }
    }

    #[test]
    fn a_world_is_blocked_for_two_draws_and_then_climbs_back() {
        let (map, _, _) = clone_wars(Side::B);
        let planet = map.id(at(&map, "kashyyyk")).clone();
        let mut memory = Hunt::default();
        memory.chosen.insert(planet.clone(), 4);
        let factors: Vec<f64> = (5..=9).map(|draw| recency(&memory, &planet, draw, 2)).collect();
        assert!(factors[0] <= 0.0 && factors[1] <= 0.0, "{factors:?}");
        assert!((factors[2] - 1.0 / 3.0).abs() < 1e-9 && (factors[3] - 2.0 / 3.0).abs() < 1e-9 && (factors[4] - 1.0).abs() < 1e-9, "{factors:?}");
    }

    #[test]
    fn the_opening_draw_on_classic_favors_the_pockets_of_the_separatists() {
        let (map, state, _) = clone_wars(Side::B);
        let goals = goals(&map, &state, Side::B);
        let memory = Hunt::default();
        let share = |names: &[&str]| {
            let all: f64 = map
                .planets()
                .filter(|planet| map.capturable(*planet) && state.owner(*planet) != Some(Side::B))
                .map(|planet| weight(&map, &state, goals, &memory, planet, block(&state, Side::B)))
                .sum();
            names.iter().map(|name| weight(&map, &state, goals, &memory, at(&map, name), 2)).sum::<f64>() / all
        };
        assert!(share(&["mustafar", "utapau"]) > 0.3, "{}", share(&["mustafar", "utapau"]));
        assert!(share(&["kashyyyk"]) < 0.2, "{}", share(&["kashyyyk"]));
    }

    #[test]
    fn a_target_is_kept_until_its_ship_dies_and_the_next_one_differs() {
        let (map, mut state, _) = clone_wars(Side::B);
        // All neutral, so every world has an open route and there are enough to tell redraws apart.
        for planet in map.planets().filter(|planet| map.capturable(*planet)) {
            state.set_owner(planet, None);
        }
        for seed in 0..200 {
            let mut memory = seeded(seed);
            let goals = goals(&map, &state, Side::B);
            assign(&map, &state, goals, &mut memory);
            let first = memory.targets.values().next().expect("a target").clone();
            assign(&map, &state, goals, &mut memory);
            assert_eq!(memory.draws, 1, "seed {seed}: kept, not redrawn");
            let ship = state.fleet(Side::B)[0].id();
            memory.targets.remove(&ship);
            let mut seen = vec![first];
            for _ in 0..2 {
                assign(&map, &state, goals, &mut memory);
                let next = memory.targets.remove(&ship).expect("a target");
                assert!(!seen.contains(&next), "seed {seed}: {next} drawn again within two draws of {seen:?}");
                seen.push(next);
            }
        }
        state.set_owner(at(&map, "kashyyyk"), Some(Side::B));
        let mut memory = seeded(0);
        memory.targets.insert(state.fleet(Side::B)[0].id(), map.id(at(&map, "kashyyyk")).clone());
        assign(&map, &state, goals(&map, &state, Side::B), &mut memory);
        assert_ne!(memory.targets.values().next().map(gc_content::PlanetId::as_str), Some("kashyyyk"), "taken, so redrawn");
    }

    #[test]
    fn the_last_world_left_is_drawn_even_when_just_chosen() {
        let (map, mut state, _) = clone_wars(Side::B);
        let kashyyyk = at(&map, "kashyyyk");
        for planet in map.planets().filter(|planet| map.capturable(*planet) && *planet != kashyyyk) {
            state.set_owner(planet, Some(Side::B));
        }
        let mut memory = seeded(1);
        memory.draws = 1;
        memory.chosen.insert(map.id(kashyyyk).clone(), 1);
        let hull = state.fleet(Side::B)[0];
        assert_eq!(draw(&map, &state, goals(&map, &state, Side::B), &memory, hull), Some(kashyyyk));
    }

    #[test]
    fn a_recently_attacked_world_is_not_attacked_again_even_to_defend() {
        let (map, mut state, _) = board("spec-line", "all-planets", Side::A);
        let (acap, a2, n1) = (at(&map, "acap"), at(&map, "a2"), at(&map, "n1"));
        state.set_owner(a2, Some(Side::A));
        state.set_owner(acap, None);
        state.place_only_ship(Side::A, a2);
        state.place_only_ship(Side::B, n1);
        let goals = goals(&map, &state, Side::A);
        let mut memory = seeded(3);
        memory.targets.insert(state.fleet(Side::A)[0].id(), map.id(acap).clone());
        let destinations = |memory: &Hunt| moves(&map, &state, goals, memory).iter().filter_map(|option| option.jump.map(|jump| jump.to)).collect::<Vec<_>>();
        assert_eq!(destinations(&memory), vec![n1], "the threat overrides the target");
        let strike = moves(&map, &state, goals, &memory)[0].jump.expect("strikes the ship");
        note_attack(&map, &state, Side::A, &mut memory, strike);
        assert_eq!(destinations(&memory), vec![acap], "once tried, the fleet goes back to its target");
    }

    #[test]
    fn the_memory_is_saved_with_the_campaign_and_a_save_without_it_still_loads() {
        let mut driver = campaign("classic-galaxy", "all-planets");
        let content = content();
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let commands = crate::plan_turn(&driver.campaign, Side::A, &mut Cx { now: driver.now(), rng: &mut rng, content: &content });
        for command in commands {
            driver.send(Actor::Ai(Side::A), command).expect("applies");
        }
        let kept = driver.campaign.hunt(Side::A).clone();
        assert!(kept.seed.is_some() && !kept.targets.is_empty(), "{kept:?}");
        let mut save = serde_json::to_value(&driver.campaign).expect("saves");
        let loaded: Campaign = serde_json::from_value(save.clone()).expect("loads");
        assert_eq!(loaded.hunt(Side::A), &kept);
        save.as_object_mut().expect("an object").remove("hunts").expect("saved");
        let older: Campaign = serde_json::from_value(save).expect("an older save loads");
        assert_eq!(older.hunt(Side::A), &Hunt::default());
    }

    /// Hands `side` every world but `theirs`.
    fn hand_over(map: &Map, state: &mut State, side: Side, theirs: &[&str]) {
        for planet in map.planets().filter(|planet| map.capturable(*planet)) {
            let enemy = theirs.iter().any(|name| at(map, name) == planet);
            state.set_owner(planet, Some(if enemy { side.opponent() } else { side }));
        }
    }

    #[test]
    fn a_ship_goes_round_enemy_worlds_and_through_neutral_ones_and_enemy_ships() {
        let (map, mut state, _) = clone_wars(Side::B);
        hand_over(&map, &mut state, Side::B, &["mustafar", "naboo", "utapau", "endor"]);
        state.set_owner(at(&map, "dagobah"), None);
        state.place_only_ship(Side::A, at(&map, "dagobah"));
        state.place_only_ship(Side::B, at(&map, "geonosis"));
        let mustafar = at(&map, "mustafar");
        let mut memory = seeded(0);
        memory.targets.insert(state.fleet(Side::B)[0].id(), map.id(mustafar).clone());
        for step in ["star07", "star06", "dagobah", "star05", "mustafar"] {
            let options = moves(&map, &state, goals(&map, &state, Side::B), &memory);
            let destinations: Vec<usize> = options.iter().filter_map(|option| option.jump.map(|jump| jump.to)).collect();
            assert_eq!(destinations, vec![at(&map, step)], "towards {step}");
            state.place_only_ship(Side::B, at(&map, step));
        }
    }

    #[test]
    fn a_world_behind_an_enemy_world_is_never_drawn() {
        let (map, mut state, _) = clone_wars(Side::B);
        let behind = ["mustafar", "coruscant", "mygeeto", "yavin", "scarif", "hoth", "endor", "polis-massa"];
        let all: Vec<&str> = behind.iter().chain(&["naboo", "kashyyyk", "tatooine", "dagobah", "utapau", "felucia"]).copied().collect();
        hand_over(&map, &mut state, Side::B, &all);
        state.place_only_ship(Side::B, at(&map, "geonosis"));
        for seed in 0..200 {
            let mut memory = seeded(seed);
            assign(&map, &state, goals(&map, &state, Side::B), &mut memory);
            let target = memory.targets.values().next().expect("a target").as_str();
            assert!(!behind.contains(&target), "seed {seed}: {target} is behind an enemy world");
        }
        let mut memory = seeded(0);
        memory.targets.insert(state.fleet(Side::B)[0].id(), map.id(at(&map, "mustafar")).clone());
        assign(&map, &state, goals(&map, &state, Side::B), &mut memory);
        assert_ne!(memory.targets.values().next().map(gc_content::PlanetId::as_str), Some("mustafar"), "cut off, so redrawn");
    }

    #[test]
    fn two_ships_never_share_a_target() {
        let (map, mut state, _) = clone_wars(Side::B);
        state.add_ship(Side::B, at(&map, "dagobah"));
        for seed in 0..200 {
            let mut memory = seeded(seed);
            assign(&map, &state, goals(&map, &state, Side::B), &mut memory);
            let targets: Vec<_> = memory.targets.values().collect();
            assert!(targets.len() == 2 && targets[0] != targets[1], "seed {seed}: {targets:?}");
        }
    }
}
