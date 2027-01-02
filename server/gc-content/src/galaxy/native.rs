//! Applies native maps to a galaxy: every planet's battles, and the galaxy-wide ones, on worlds of one era.

use rand::RngCore;

use super::Galaxy;
use crate::native_worlds::NativeRemap;

impl Galaxy {
    /// The galaxy with each planet's link and fallback moved onto worlds of the remap's era (the map's own
    /// stand-ins first, else the planet's type, one drawn world per planet), and the orbit battle and galaxy
    /// fallback likewise. The stand-ins are used up, so the result carries none.
    #[must_use]
    pub fn with_native_battles(&self, remap: &NativeRemap<'_>, rng: &mut dyn RngCore) -> Galaxy {
        let mut native = self.clone();
        for planet in &mut native.planets {
            let own = std::mem::take(&mut planet.era_fallbacks);
            let (link, fallback) =
                remap.planet(planet.layout.look, planet.battle.as_ref(), planet.fallback_battle.as_ref(), &own, rng);
            planet.battle = link;
            planet.fallback_battle = fallback;
        }
        let (space, fallback) = remap.planet(None, Some(&self.space_battle), self.fallback_battle.as_ref(), &[], rng);
        if let Some(space) = space {
            native.space_battle = space;
        }
        native.fallback_battle = fallback;
        native
    }
}
