//! Galactic Conquest rules: the campaign state, the commands that change it, and the events it emits.
//!
//! Everything is pure and deterministic. Time, randomness, and content come in through [`Cx`]; nothing
//! here does I/O. [`Campaign::handle`] is the only way to change a campaign, and it either applies a
//! command completely or rejects it and changes nothing.

mod bans;
mod battle;
mod board;
mod campaign;
mod clock;
mod comeback;
mod command;
mod cx;
mod economy;
mod event;
mod health;
mod hunt;
mod ids;
mod office;
mod orders;
mod phase;
mod play;
mod policy;
mod reject;
mod roster;
mod selection;
mod settings;
mod snapshot;
mod stats;
mod view;

pub use battle::{Fight, HostStatus, PlayerStat, Record, Report, Stage, placements};
pub use board::{Board, Fleet, Ship, Waiting};
pub use campaign::{Campaign, Ended, Hosting, Meta};
pub use clock::{Clock, PauseCause, Timer};
pub use comeback::{COMEBACK_CATEGORY, COMEBACK_UPGRADE, Comeback, Streak};
pub use command::{Actor, Command};
pub use cx::Cx;
pub use economy::{Economy, Market, Progress, Purchase, TrendPoint, TurnClose, TurnRecord};
pub use event::{Event, IncomeSource, StockOwner};
pub use health::{
    HEARTBEAT_DEGRADED_MS, HEARTBEAT_DISCONNECTED_MS, HEARTBEAT_LOSING_MS, Health, HealthStatus,
    PING_BAD_MS, PING_DEGRADED_MS, Signal, classify, commander_link_is_bad,
};
pub use hunt::Hunt;
pub use ids::{Credits, Millis, PlayerId, ShipId};
pub use office::{
    BallotResult, CallBlock, Contest, Decision, HandOverBlock, Office, Succession, SuccessionReason,
    electorate, petition_threshold, quorum,
};
pub use orders::{Orders, Vote};
pub use phase::{Cursor, Phase, PhaseName, Turn};
pub use play::Play;
pub use reject::Reject;
pub use roster::{KyberIdentity, ModSync, Player, Role, Roster, SyncStatus, clean_name};
pub use settings::{
    AI_INCOME_RANGE, BattleSize, BotCaps, DEFAULT_AI_INCOME_PERCENT, DEFAULT_BOT_AIM, HIGH_AI_INCOME_PERCENT, LARGE_BATTLE_SIDE,
    LateJoin, MAX_BOT_AIM, MAX_COMEBACK_LOSSES, ModEntry, PLAYER_RANGE, Settings, SettingsError, WinCondition,
};
pub use snapshot::{Catalog, CatalogItem, FactionCard, PricedRung, Snapshot, Unit, Upgrade};
pub use stats::{Score, Standing, Stats};
pub use view::{
    BattleKind, BattleView, BonusView, CampaignView, CandidateView, ClockView, CommanderRow,
    ElectionView, FleetView, HoldVotes, MyVote, PlanetView, PlayerRow, RungView, ShipView,
    ShipVoter, ShipVotes, ShopItemView, ShopView, StockView, SuccessionView, SuccessorView, TrendView, Viewer, WaitingView,
    YouView,
};
