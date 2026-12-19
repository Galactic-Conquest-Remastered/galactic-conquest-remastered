//! One turn of the planner's model of the rules: both sides' jumps resolve in order, each battle splits the chance.
//!
//! It mirrors `gc-domain`'s engine: the first mover resolves first, one Supremacy fight decides an occupied world,
//! a side that loses a ship before its step makes no move, taking a neutral world pays its conquer credit, and a side
//! left without ships respawns at turn end.

use gc_content::{PerSide, Side};
use gc_domain::{ShipId, WinCondition};

use super::{Hull, Jump, State};
use crate::map::Map;

/// Chance the attacker wins a battle. Battles are Battlefront matches the planner cannot foresee, so it
/// assumes even odds; raising it makes every side bolder in the model.
pub(crate) const ATTACK_ODDS: f64 = 0.5;

/// Id given to a ship the model respawns; real ids count up from 1, so it never collides.
const RESPAWNED: ShipId = ShipId::new(u32::MAX);

/// One possible end of a turn and its chance.
#[derive(Debug, Clone)]
pub(crate) struct Outcome {
    /// Chance of this end, from 0 to 1.
    pub(crate) chance: f64,
    /// The board after it.
    pub(crate) state: State,
}

/// A turn in progress along one chain of battle results.
#[derive(Debug, Clone)]
struct Branch {
    chance: f64,
    state: State,
    stalled: Vec<Side>,
}

impl State {
    /// Every way one turn can end when both sides make the given jumps.
    pub(crate) fn play(&self, map: &Map, orders: &PerSide<Option<Jump>>) -> Vec<Outcome> {
        let first = self.first;
        let mut branches = vec![Branch { chance: 1.0, state: self.clone(), stalled: Vec::new() }];
        for (side, waiting) in [(first, Some(first.opponent())), (first.opponent(), None)] {
            branches = branches.into_iter().flat_map(|branch| branch.step(map, side, orders[side], waiting)).collect();
        }
        branches.into_iter().map(|branch| branch.finish(map)).collect()
    }

    /// Moves the jumping ship when it still sits at the start and the landing has no friendly ship; true when it moved.
    fn relocate(&mut self, side: Side, jump: Jump) -> bool {
        let blocked = self.ship_at(side, jump.to);
        match self.fleets[side].iter_mut().find(|hull| hull.id == jump.ship && hull.at == jump.from) {
            Some(hull) if !blocked => {
                hull.at = jump.to;
                true
            }
            _ => false,
        }
    }

    /// Removes a ship; returns true when it existed.
    fn remove(&mut self, side: Side, ship: ShipId) -> bool {
        let before = self.fleets[side].len();
        self.fleets[side].retain(|hull| hull.id != ship);
        self.fleets[side].len() != before
    }

    /// Hands a capturable planet to `side` and checks the win rule.
    fn capture(&mut self, map: &Map, side: Side, planet: usize) {
        if map.capturable(planet) {
            self.owners[planet] = Some(side);
            self.winner = self.winner.or_else(|| self.victor(map));
        }
    }

    /// Hands a neutral capturable planet to `side` and pays it the conquer credit.
    fn conquer(&mut self, map: &Map, side: Side, planet: usize) {
        if map.capturable(planet) {
            self.credits[side] += map.conquer(planet);
            self.capture(map, side, planet);
        }
    }

    /// Pays `side` the capture reward for taking the enemy world `planet`.
    fn pay_win(&mut self, map: &Map, side: Side, planet: usize) {
        self.credits[side] += map.payout(planet).win;
    }

    /// Pays `side` its defence share for holding its own world `planet`.
    fn pay_hold(&mut self, map: &Map, side: Side, planet: usize) {
        self.credits[side] += map.payout(planet).defend[side];
    }

    /// Pays `side` the loss reward of a failed ground attack at `planet`.
    fn pay_loss(&mut self, map: &Map, side: Side, planet: usize) {
        self.credits[side] += map.payout(planet).loss;
    }

    /// The side that meets the win rule, if any.
    fn victor(&self, map: &Map) -> Option<Side> {
        match map.win() {
            WinCondition::Capital => {
                Side::BOTH.into_iter().find(|side| map.capital(side.opponent()).is_some_and(|capital| self.owners[capital] == Some(*side)))
            }
            WinCondition::AllPlanets => {
                let mut owners = map.planets().filter(|planet| map.capturable(*planet)).map(|planet| self.owners[planet]);
                let first = owners.next()??;
                owners.all(|owner| owner == Some(first)).then_some(first)
            }
        }
    }

    /// Gives a side with no ships one ship at its free capital, else at its first free world.
    fn respawn(&mut self, map: &Map, side: Side) {
        if !self.fleets[side].is_empty() {
            return;
        }
        let free = |planet: &usize| self.owners[*planet] == Some(side) && !self.any_ship_at(*planet);
        if let Some(at) = map.capital(side).filter(free).or_else(|| map.planets().find(free)) {
            self.fleets[side].push(Hull { id: RESPAWNED, at });
        }
    }
}

impl Branch {
    /// Resolves one side's jump; a battle splits the branch in two.
    fn step(mut self, map: &Map, side: Side, order: Option<Jump>, waiting: Option<Side>) -> Vec<Branch> {
        let Some(jump) = order.filter(|_| self.state.winner.is_none() && !self.stalled.contains(&side)) else {
            return vec![self];
        };
        if !self.state.relocate(side, jump) {
            return vec![self];
        }
        let enemy = side.opponent();
        if self.state.ship_at(enemy, jump.to) || self.state.owner(jump.to) == Some(enemy) {
            return self.battle(map, side, jump, waiting);
        }
        if self.state.owner(jump.to).is_none() {
            self.state.conquer(map, side, jump.to);
        }
        vec![self]
    }

    /// The two results of an attack: the attacker takes the world, or loses its ship. A failed attack pays the
    /// defender its defence share when it owns the world (a hold); a failed ground attack also pays the attacker the
    /// loss reward, and a failed space attack pays it nothing.
    fn battle(self, map: &Map, side: Side, jump: Jump, waiting: Option<Side>) -> Vec<Branch> {
        let enemy = side.opponent();
        let orbit = self.state.ship_at(enemy, jump.to);
        let mut won = Branch { chance: self.chance * ATTACK_ODDS, ..self.clone() };
        let mut lost = Branch { chance: self.chance * (1.0 - ATTACK_ODDS), ..self };
        won.attacker_wins(map, side, jump.to, waiting);
        lost.state.remove(side, jump.ship);
        if lost.state.owner(jump.to) == Some(enemy) {
            lost.state.pay_hold(map, enemy, jump.to);
        }
        if !orbit {
            lost.state.pay_loss(map, side, jump.to);
        }
        vec![won, lost]
    }

    /// The attacker's win: defending ships die, the world changes hands, an enemy world pays the attacker the capture
    /// (its former owner gets nothing), and a neutral one the conquer credit.
    fn attacker_wins(&mut self, map: &Map, side: Side, planet: usize, waiting: Option<Side>) {
        let enemy = side.opponent();
        let defenders: Vec<ShipId> = self.state.fleets[enemy].iter().filter(|hull| hull.at == planet).map(|hull| hull.id).collect();
        for ship in defenders {
            if self.state.remove(enemy, ship) && waiting == Some(enemy) && !self.stalled.contains(&enemy) {
                self.stalled.push(enemy);
            }
        }
        match self.state.owner(planet) {
            None => self.state.conquer(map, side, planet),
            Some(owner) if owner == enemy => {
                self.state.capture(map, side, planet);
                self.state.pay_win(map, side, planet);
            }
            Some(_) => {}
        }
    }

    /// Ends the turn: respawns empty sides and hands the first move to the other side.
    fn finish(mut self, map: &Map) -> Outcome {
        if self.state.winner.is_none() {
            for side in Side::BOTH {
                self.state.respawn(map, side);
            }
        }
        self.state.first = self.state.first.opponent();
        Outcome { chance: self.chance, state: self.state }
    }
}

#[cfg(test)]
mod tests {
    use gc_content::{PerSide, Side};

    use super::{ATTACK_ODDS, Jump};
    use serde_json::json;

    use crate::fixture::{at, board, board_from, campaign_with};
    use crate::map::Map;
    use crate::state::{Outcome, State};

    /// A jump of `side`'s only ship to `to`.
    fn jump(state: &State, side: Side, to: usize) -> Jump {
        let hull = state.fleet(side)[0];
        Jump { ship: hull.id(), from: hull.at(), to }
    }

    /// The first outcome `pick` accepts.
    fn find(outcomes: &[Outcome], pick: impl Fn(&Outcome) -> bool) -> &Outcome {
        outcomes.iter().find(|outcome| pick(outcome)).expect("the outcome exists")
    }

    #[test]
    fn a_first_movers_orbit_win_stalls_the_waiting_side() {
        let (map, mut state, _) = board("spec-line", "all-planets", Side::A);
        let (n1, b2) = (at(&map, "n1"), at(&map, "b2"));
        state.set_owner(n1, Some(Side::A));
        state.place_only_ship(Side::A, n1);
        state.place_only_ship(Side::B, b2);
        let orders = PerSide::from_fn(|side| Some(jump(&state, side, if side == Side::A { b2 } else { n1 })));
        let outcomes = state.play(&map, &orders);
        let won = find(&outcomes, |outcome| outcome.state.owner(b2) == Some(Side::A));
        assert_eq!(won.state.owner(n1), Some(Side::A), "the stalled side never attacked");
        assert!((won.chance - ATTACK_ODDS).abs() < 1e-9);
    }

    /// The spec-line board with holding a world paying half a capture.
    fn half_defence_board() -> (Map, State) {
        let (map, state, _) = board_from(&campaign_with("spec-line", "all-planets", &json!({ "startingUnits": 5, "defendReward": 0.5 })), Side::A);
        (map, state)
    }

    #[test]
    fn a_ground_loss_removes_the_attacker_and_pays_the_defender() {
        let (map, mut state) = half_defence_board();
        let (a2, b2) = (at(&map, "a2"), at(&map, "b2"));
        state.place_only_ship(Side::A, at(&map, "n1"));
        state.set_owner(at(&map, "n1"), Some(Side::A));
        let orders = PerSide::from_fn(|side| (side == Side::A).then(|| jump(&state, side, b2)));
        let outcomes = state.play(&map, &orders);
        let lost = find(&outcomes, |outcome| outcome.state.owner(b2) == Some(Side::B));
        assert!(lost.state.fleet(Side::A).iter().all(|hull| hull.at() != b2), "the attacker died");
        assert!(map.payout(b2).defend[Side::B] > 0, "holding pays at a half share");
        assert_eq!(lost.state.credits(Side::B), state.credits(Side::B) + map.payout(b2).defend[Side::B], "the defender holds and earns its defence share");
        assert_eq!(lost.state.credits(Side::A), state.credits(Side::A) + map.payout(b2).loss, "the attacker earns the loss reward");
        assert_eq!(state.owner(a2), Some(Side::A));
        let won = find(&outcomes, |outcome| outcome.state.owner(b2) == Some(Side::A));
        assert_eq!(won.state.credits(Side::B), state.credits(Side::B), "a defender that loses its world earns nothing");
        assert_eq!(won.state.credits(Side::A), state.credits(Side::A) + map.payout(b2).win);
    }

    #[test]
    fn a_failed_space_attack_pays_the_holder_its_defence_share_and_the_attacker_nothing() {
        let (map, mut state) = half_defence_board();
        let (n1, b2) = (at(&map, "n1"), at(&map, "b2"));
        state.place_only_ship(Side::A, n1);
        state.set_owner(n1, Some(Side::A));
        state.place_only_ship(Side::B, b2);
        let orders = PerSide::from_fn(|side| (side == Side::A).then(|| jump(&state, side, b2)));
        let outcomes = state.play(&map, &orders);
        let lost = find(&outcomes, |outcome| outcome.state.owner(b2) == Some(Side::B));
        assert_eq!(lost.state.credits(Side::B), state.credits(Side::B) + map.payout(b2).defend[Side::B]);
        assert_eq!(lost.state.credits(Side::A), state.credits(Side::A));
    }

    #[test]
    fn holding_pays_the_shipped_defence_share_by_default() {
        let (map, _, _) = board("spec-line", "all-planets", Side::A);
        let defend = map.payout(at(&map, "b2")).defend;
        assert!(defend[Side::A] > 0 && defend[Side::A] == defend[Side::B], "the shipped defence share is 0.4");
    }

    #[test]
    fn taking_a_neutral_world_pays_its_conquer_credit() {
        let (map, state, _) = board("spec-line", "all-planets", Side::A);
        let (a2, n1) = (at(&map, "a2"), at(&map, "n1"));
        let mut state = state;
        state.set_owner(a2, Some(Side::A));
        state.place_only_ship(Side::A, a2);
        assert!(map.conquer(n1) > 0, "the neutral world pays a conquer credit");
        let orders = PerSide::from_fn(|side| (side == Side::A).then(|| jump(&state, side, n1)));
        let outcomes = state.play(&map, &orders);
        assert_eq!(outcomes.len(), 1, "a neutral capture is no battle");
        assert_eq!(outcomes[0].state.owner(n1), Some(Side::A));
        assert_eq!(outcomes[0].state.credits(Side::A), state.credits(Side::A) + map.conquer(n1));
    }

    #[test]
    fn taking_the_enemy_capital_wins_under_the_capital_rule() {
        let (map, state, _) = board("spec-line", "capital", Side::A);
        let bcap = at(&map, "bcap");
        let orders = PerSide::from_fn(|side| (side == Side::A).then(|| jump(&state, side, bcap)));
        let outcomes = state.play(&map, &orders);
        assert!(outcomes.iter().any(|outcome| outcome.state.winner() == Some(Side::A)));
        assert!(outcomes.iter().any(|outcome| outcome.state.winner().is_none()));
    }
}
