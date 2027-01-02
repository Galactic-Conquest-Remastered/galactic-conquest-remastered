//! The contract with Kyber: what a battle server launches, the per-match plugin config, how the
//! plugin's result events become a battle report, and the chat link between the master and the plugin.
//!
//! Everything here is pure. The server draws the match keys, writes the files, and runs the launcher.

mod event;
pub mod link;
mod lua;
mod plan;
mod unlocks;

pub use event::{BadEvent, Kind, LOG_MARKER, Outcome, PlayerLine, PluginEvent, Used, from_log_line, interpret, parse};
pub use lua::literal as lua_literal;
pub use plan::{
    Armed, BattleSpec, GearLimits, Host, Keys, Link, LinkConfig, ModRef, NoBattle, Plan, PluginConfig, Revoked, RosterRow, ShopLimits, TeamAim, UnitRow,
    plan,
    roster_rows,
};
pub use unlocks::{Progression, revoked, snap_rank};

impl PluginConfig {
    /// The config as the `server/gc-config.lua` module the plugin requires.
    ///
    /// # Panics
    /// Never: the config always serializes.
    #[must_use]
    pub fn to_lua(&self) -> String {
        let value = serde_json::to_value(self).expect("plugin config serializes");
        format!("return {}\n", lua::literal(&value))
    }
}
