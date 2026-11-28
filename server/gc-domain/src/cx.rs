//! The outside inputs a command may use: the current time, a random source, and the content library.

use std::fmt;

use gc_content::Content;
use rand::RngCore;

use crate::ids::Millis;

/// Everything from outside the campaign a rule may read. The same inputs always give the same result.
pub struct Cx<'a> {
    /// The current time.
    pub now: Millis,
    /// Randomness for battle rolls and respawns.
    pub rng: &'a mut dyn RngCore,
    /// Loaded galaxies, factions, and catalogs.
    pub content: &'a Content,
}

impl fmt::Debug for Cx<'_> {
    /// Shows the time only; the random source and content are opaque.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Cx").field("now", &self.now).finish_non_exhaustive()
    }
}
