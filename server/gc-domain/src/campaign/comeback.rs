//! The comeback bonus on the campaign: counting each battle's loser, showing a new bonus on the map, and what the
//! bonus adds to a side's battles.

use gc_content::{PlanetId, Side};

use super::Campaign;
use crate::comeback::{COMEBACK_CATEGORY, COMEBACK_UPGRADE, Comeback, Streak};
use crate::event::Event;
use crate::ids::ShipId;
use crate::snapshot::{Unit, Upgrade};

impl Campaign {
    /// One side's battle losses in a row and its comeback bonus.
    #[must_use]
    pub fn streak(&self, side: Side) -> &Streak {
        &self.streaks[side]
    }

    /// Spawns of `unit` the comeback bonus adds to each of `side`'s battles: one of every hero not already unlocked for
    /// good, while it lasts. They are never spent: owned stock dies first, and the bonus copy comes back next battle.
    #[must_use]
    pub fn comeback_spawns(&self, side: Side, unit: &Unit) -> u32 {
        let hero = self.streaks[side].active() && unit.category.id() == COMEBACK_CATEGORY;
        u32::from(hero && !self.market(side).unlimited(unit, &self.economy[side]))
    }

    /// The rung the comeback bonus lifts `upgrade` to in `side`'s battles (the top gun tier), or `None`.
    #[must_use]
    pub fn comeback_rung(&self, side: Side, upgrade: &Upgrade) -> Option<u32> {
        (self.streaks[side].active() && upgrade.id.as_str() == COMEBACK_UPGRADE).then(|| upgrade.top_rung())
    }

    /// The rung `upgrade` stands at in `side`'s battles: the shop's effective rung, or the comeback's when higher.
    #[must_use]
    pub fn battle_rung(&self, side: Side, upgrade: &Upgrade) -> u32 {
        let owned = self.market(side).effective_rung(upgrade, &self.economy[side]);
        self.comeback_rung(side, upgrade).map_or(owned, |rung| rung.max(owned))
    }

    /// Counts a settled battle at `planet`: the winner's streak ends, the loser's grows, and a loser reaching the
    /// setting gets the comeback bonus, shown on its ship nearest the battle (or on its respawn when it has none).
    pub(super) fn count_streaks(&mut self, planet: &PlanetId, winner: Side) {
        self.streaks[winner].won();
        let loser = winner.opponent();
        let battle = u32::try_from(self.stats.history().len()).unwrap_or(u32::MAX);
        let threshold = self.meta.settings.comeback_after_losses;
        let ship = self.ship_nearest(loser, planet);
        if self.streaks[loser].lost(battle, threshold, ship) {
            self.emit(Event::ComebackGained { side: loser, ship });
        }
    }

    /// Shows a comeback still waiting for a ship on `side`'s respawned `ship`; true when it did.
    pub(super) fn show_comeback_on_respawn(&mut self, side: Side, ship: ShipId) -> bool {
        self.streaks[side].respawned(ship)
    }

    /// `side`'s ship on the board fewest hyperlane jumps from `planet` (lowest id on a tie), if it has one.
    fn ship_nearest(&self, side: Side, planet: &PlanetId) -> Option<ShipId> {
        let jumps = self.snapshot.galaxy.jumps_from(planet.as_str());
        self.board
            .fleet(side)
            .ships()
            .iter()
            .filter_map(|ship| ship.planet.as_ref().map(|at| (jumps.get(at.as_str()).copied().unwrap_or(u32::MAX), ship.id)))
            .min()
            .map(|(_, id)| id)
    }

    /// Every side's comeback bonus, for the board view.
    pub(crate) fn comebacks(&self) -> gc_content::PerSide<Option<Comeback>> {
        gc_content::PerSide::from_fn(|side| self.streaks[side].comeback)
    }
}
