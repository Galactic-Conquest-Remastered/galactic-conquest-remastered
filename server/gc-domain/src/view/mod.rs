//! What one viewer may see of the campaign, with every rule-derived value already computed.

mod board;
mod politics;
mod rewards;
mod shop;
mod trend;

use gc_content::{Galaxy, PerSide, Side};
use serde::Serialize;

use crate::battle::{Fight, HostStatus, Record, Stage};
use crate::campaign::{Campaign, Ended, Hosting};
use crate::clock::Timer;
use crate::comeback::Comeback;
use crate::health::Health;
use crate::ids::{Credits, Millis, PlayerId};
use crate::phase::{Phase, PhaseName};
use crate::roster::{ModSync, Player, Role, SyncStatus};
use crate::settings::Settings;
use crate::snapshot::FactionCard;
use crate::stats::{Score, Standing};

pub use board::{FleetView, HoldVotes, MyVote, PlanetView, ShipView, ShipVoter, ShipVotes, WaitingView};
pub use politics::{CandidateView, CommanderRow, ElectionView, SuccessionView, SuccessorView};
pub use rewards::BonusView;
pub use shop::{RungView, ShopItemView, ShopView};
pub use trend::TrendView;

/// Who is looking: a seat, or a spectator without one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Viewer {
    /// A seat in the campaign (possibly not yet joined).
    Seat(PlayerId),
    /// Someone without a seat.
    Spectator,
    /// A side's commander without a seat: the AI opponent, which sees what a human commander sees.
    Commander(Side),
}

/// The viewer's own seat.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YouView {
    /// Seat id.
    pub id: PlayerId,
    /// Display name.
    pub name: String,
    /// Side, if any.
    pub side: Option<Side>,
    /// Player or observer.
    pub role: Role,
    /// True for the bound host seat.
    pub is_host: bool,
    /// True when the seat commands its side.
    pub is_commander: bool,
}

/// The planning clock as the client counts it down against `serverTime`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockView {
    /// When planning opened.
    pub started_at: Millis,
    /// Running deadline, if any.
    pub deadline: Option<Millis>,
    /// Time left while paused.
    pub paused_remaining_ms: Option<u64>,
    /// Whole seconds left at `serverTime` (0 without a timer).
    pub seconds_left: u64,
}

/// The battle server and last result, for the map chips.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleView {
    /// `idle`, `starting`, `ready`, `failed`, or `ended`.
    pub kind: BattleKind,
    /// Orbit or ground, for the live or last fight.
    pub stage: Option<Stage>,
    /// Planet of the live or last fight.
    pub planet: Option<gc_content::PlanetId>,
    /// Kyber level path of the live fight.
    pub map: Option<String>,
    /// Kyber mode id of the live fight.
    pub mode: Option<String>,
    /// Attacker of the live or last fight.
    pub attacker: Option<Side>,
    /// Defender of the live or last fight.
    pub defender: Option<Side>,
    /// True when the viewer's side fights the live or last fight.
    pub viewer_participates: bool,
    /// Why the battle server failed.
    pub kyber_error: Option<String>,
    /// Winner of the last fight (when `kind` is `ended`).
    pub winner: Option<Side>,
    /// The viewer's eliminations in the last fight.
    pub eliminations: Option<u32>,
    /// The viewer's deaths in the last fight.
    pub deaths: Option<u32>,
    /// Battles finished so far.
    pub history_count: u32,
    /// True while the live fight decides the campaign.
    pub final_battle: bool,
}

/// Battle chip state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BattleKind {
    /// No battle has been fought.
    Idle,
    /// The live fight's server is launching.
    Starting,
    /// The live fight's server is joinable.
    Ready,
    /// The live fight's server failed.
    Failed,
    /// No live fight; the last one ended.
    Ended,
}

/// One seat on the roster with its standing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerRow {
    /// Seat id.
    pub id: PlayerId,
    /// Display name.
    pub name: String,
    /// Side, if any.
    pub side: Option<Side>,
    /// Player or observer.
    pub role: Role,
    /// Connected now.
    pub connected: bool,
    /// Connection health.
    pub health: Health,
    /// Mod sync report.
    pub mod_sync: Option<ModSync>,
    /// True for the side's commander.
    pub is_commander: bool,
    /// True for the host seat.
    pub is_host: bool,
    /// Campaign totals.
    pub score: Score,
    /// Standing, for sided players.
    pub standing: Option<Standing>,
}

/// A side's stock of count-mode units and its unlocks, for the campaign tab.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockView {
    /// Team stock per item.
    pub pool: Vec<(gc_content::Slug, u32)>,
    /// Unlocked unlock-mode items.
    pub unlocks: Vec<gc_content::Slug>,
}

/// Everything one viewer may see.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignView {
    /// The server clock when this view was built.
    pub server_time: Millis,
    /// Turn number.
    pub turn: u32,
    /// Phase name.
    pub phase: PhaseName,
    /// Side resolving first this turn.
    pub first_mover: Side,
    /// Side whose resolution a battle paused, if any.
    pub resolving_side: Option<Side>,
    /// Planning clock, during planning.
    pub clock: Option<ClockView>,
    /// Sides with no connected player; planning is paused while this is not empty.
    pub waiting_for: Vec<Side>,
    /// The last turn whose clock ran out with no ship orders on either side.
    pub last_inaction: Option<u32>,
    /// The winner, once won.
    pub winner: Option<Side>,
    /// The viewer's own seat, when joined.
    pub you: Option<YouView>,
    /// Host settings.
    pub settings: Settings,
    /// Hosting facts.
    pub hosting: Hosting,
    /// The side a co-op team plays; the AI plays the other. `None` in the other modes.
    pub coop_side: Option<Side>,
    /// The host seat and name.
    pub host: Option<(PlayerId, String)>,
    /// Set when the local host left.
    pub ended: Option<Ended>,
    /// The campaign galaxy (layout and battles).
    pub galaxy: Galaxy,
    /// Faction cards.
    pub factions: PerSide<FactionCard>,
    /// Planets with ownership and derived marks.
    pub planets: Vec<PlanetView>,
    /// Planets owned per side.
    pub ownership: PerSide<u32>,
    /// Both fleets; enemy orders and enemy ships bought this turn are hidden.
    pub fleets: PerSide<FleetView>,
    /// Each side's comeback bonus while it lasts, with the ship the map shows it on.
    pub comebacks: PerSide<Option<Comeback>>,
    /// The viewer's single advisory turn vote.
    pub my_vote: Option<MyVote>,
    /// Commander rows of both sides.
    pub commanders: PerSide<CommanderRow>,
    /// The latest succession on the viewer's side.
    pub succession: Option<SuccessionView>,
    /// Treasury per side; only the viewer's own side is filled.
    pub treasury: PerSide<Option<Credits>>,
    /// The viewer's side shop.
    pub shop: Option<ShopView>,
    /// The viewer's side election.
    pub election: Option<ElectionView>,
    /// Stock and unlocks per side; only the viewer's own side is filled.
    pub stock: PerSide<Option<StockView>>,
    /// Battle chip state.
    pub battle: BattleView,
    /// Finished battles.
    pub history: Vec<Record>,
    /// Each side's credits, troops and upgrade rungs per turn, for the Campaign tab's graphs; both sides, live.
    pub trends: PerSide<TrendView>,
    /// Every seat.
    pub players: Vec<PlayerRow>,
    /// Players whose mods are not yet synced (when the campaign has mods).
    pub unsynced: Vec<PlayerId>,
}

impl Campaign {
    /// Builds the view for `viewer` at `now`.
    #[must_use]
    pub fn view(&self, viewer: Viewer, now: Millis) -> CampaignView {
        let seat = match viewer {
            Viewer::Seat(id) => self.roster().get(id).map(|player| (id, player)),
            Viewer::Spectator | Viewer::Commander(_) => None,
        };
        let side = match viewer {
            Viewer::Commander(side) => Some(side),
            _ => seat.and_then(|(_, player)| player.side.filter(|_| player.role == Role::Player)),
        };
        let me = seat.map(|(id, _)| id);
        let planets = self.planet_views(side);
        let (first_mover, resolving_side) = self.resolution_view();
        CampaignView {
            server_time: now,
            turn: self.turn().number,
            phase: self.turn().phase.name(),
            first_mover,
            resolving_side,
            clock: self.clock_view(now),
            waiting_for: self.waiting_for(),
            last_inaction: self.turn().last_inaction,
            winner: self.winner(),
            you: seat.map(|(id, player)| self.you_view(id, player)),
            settings: self.meta().settings.clone(),
            hosting: self.meta().hosting,
            coop_side: self.coop_side(),
            host: self.meta().host.and_then(|id| {
                self.roster()
                    .get(id)
                    .map(|player| (id, player.name.clone()))
            }),
            ended: self.meta().ended.clone(),
            galaxy: self.snapshot().galaxy.clone(),
            factions: self.snapshot().factions.clone(),
            ownership: PerSide::from_fn(|each| {
                count(planets.iter().filter(|planet| planet.owner == Some(each)))
            }),
            planets,
            fleets: PerSide::from_fn(|fleet_side| self.fleet_view(fleet_side, side, me)),
            comebacks: self.comebacks(),
            my_vote: side.zip(me).and_then(|(side, me)| self.my_vote(side, me)),
            commanders: PerSide::from_fn(|each| self.commander_row(each, now)),
            succession: side.and_then(|side| self.succession_view(side, me)),
            treasury: PerSide::from_fn(|each| (side == Some(each)).then(|| self.economy(each).credits())),
            shop: side.filter(|_| self.meta().settings.shop_is_on()).map(|side| self.shop_view(side, me)),
            election: side.map(|side| self.election_view(side, me)),
            stock: PerSide::from_fn(|each| (side == Some(each)).then(|| self.stock_view(each))),
            battle: self.battle_view(side, me),
            history: self.stats().history().to_vec(),
            trends: PerSide::from_fn(|each| self.trend_view(each)),
            players: self.player_rows(),
            unsynced: self.unsynced(),
        }
    }

    /// The viewer's own seat.
    fn you_view(&self, id: PlayerId, player: &Player) -> YouView {
        YouView {
            id,
            name: player.name.clone(),
            side: player.side,
            role: player.role,
            is_host: self.meta().host == Some(id),
            is_commander: player
                .side
                .is_some_and(|side| self.office(side).is_commander(id)),
        }
    }

    /// One side's count-mode stock and unlocks.
    fn stock_view(&self, side: Side) -> StockView {
        StockView {
            pool: self
                .economy(side)
                .pool()
                .iter()
                .map(|(id, n)| (id.clone(), *n))
                .collect(),
            unlocks: self.economy(side).unlocks().to_vec(),
        }
    }

    /// First mover of this turn and the side a battle paused, if any.
    fn resolution_view(&self) -> (Side, Option<Side>) {
        match &self.turn().phase {
            Phase::Battle { cursor, .. } => (cursor.first_mover, cursor.head()),
            _ => (
                crate::phase::Cursor::for_turn(self.turn().number).first_mover,
                None,
            ),
        }
    }

    /// The planning clock at `now`.
    fn clock_view(&self, now: Millis) -> Option<ClockView> {
        let Phase::Planning { clock } = &self.turn().phase else {
            return None;
        };
        let (deadline, paused, left_ms) = match clock.timer() {
            Timer::Off => (None, None, 0),
            Timer::Running { deadline } => (Some(deadline), None, deadline.since(now)),
            Timer::Paused { remaining_ms, .. } => (None, Some(remaining_ms), remaining_ms),
        };
        Some(ClockView {
            started_at: clock.started_at(),
            deadline,
            paused_remaining_ms: paused,
            seconds_left: left_ms.div_ceil(1000),
        })
    }

    /// The battle chip for the viewer: the live fight, else the last result, else idle.
    fn battle_view(&self, side: Option<Side>, me: Option<PlayerId>) -> BattleView {
        match &self.turn().phase {
            Phase::Battle { fight, host, .. } => self.live_battle_view(fight, host, side),
            _ => self.last_battle_view(side, me),
        }
    }

    /// The chip for the fight being fought and its server status.
    fn live_battle_view(&self, fight: &Fight, host: &HostStatus, side: Option<Side>) -> BattleView {
        let (kind, kyber_error) = match host {
            HostStatus::Starting => (BattleKind::Starting, None),
            HostStatus::Ready { .. } => (BattleKind::Ready, None),
            HostStatus::Failed { message } => (BattleKind::Failed, Some(message.clone())),
        };
        BattleView {
            kind,
            stage: Some(fight.stage),
            planet: Some(fight.planet.clone()),
            map: Some(fight.map.clone()),
            mode: Some(fight.mode.clone()),
            attacker: Some(fight.attacker),
            defender: Some(fight.defender),
            viewer_participates: side.is_some_and(|side| fight.involves(side)),
            kyber_error,
            winner: None,
            eliminations: None,
            deaths: None,
            history_count: count(self.stats().history().iter()),
            final_battle: self.is_final_battle(fight.planet.as_str()),
        }
    }

    /// The chip after the last fight, with the viewer's own result; idle before any fight.
    fn last_battle_view(&self, side: Option<Side>, me: Option<PlayerId>) -> BattleView {
        let last = self.stats().history().last();
        let mine = |bag: &std::collections::BTreeMap<PlayerId, u32>| {
            me.and_then(|id| bag.get(&id).copied())
        };
        let counted = last.filter(|_| side.is_some());
        BattleView {
            kind: if last.is_some() {
                BattleKind::Ended
            } else {
                BattleKind::Idle
            },
            stage: last.map(|record| record.fight.stage),
            planet: last.map(|record| record.fight.planet.clone()),
            map: None,
            mode: None,
            attacker: last.map(|record| record.fight.attacker),
            defender: last.map(|record| record.fight.defender),
            viewer_participates: side
                .zip(last)
                .is_some_and(|(side, record)| record.fight.involves(side)),
            kyber_error: None,
            winner: last.map(|record| record.winner),
            eliminations: counted.and_then(|record| mine(&record.eliminations)),
            deaths: counted.and_then(|record| mine(&record.deaths)),
            history_count: count(self.stats().history().iter()),
            final_battle: false,
        }
    }

    /// True when taking this planet would end the campaign.
    fn is_final_battle(&self, planet: &str) -> bool {
        let galaxy = &self.snapshot().galaxy;
        if !galaxy
            .planet(planet)
            .is_some_and(gc_content::Planet::capturable)
        {
            return false;
        }
        if self.meta().settings.win_condition == crate::settings::WinCondition::Capital {
            return Side::BOTH.iter().any(|side| {
                galaxy
                    .capital_of(*side)
                    .is_some_and(|capital| capital.id().as_str() == planet)
            });
        }
        let others: Vec<Option<Side>> = galaxy
            .planets()
            .iter()
            .filter(|row| row.capturable() && row.id().as_str() != planet)
            .map(|row| self.board().owner(row.id().as_str()))
            .collect();
        let Some(Some(holder)) = others.first().copied() else {
            return false;
        };
        others.iter().all(|owner| *owner == Some(holder))
            && self
                .board()
                .owner(planet)
                .is_some_and(|owner| owner != holder)
    }

    /// Every seat with its standing.
    fn player_rows(&self) -> Vec<PlayerRow> {
        let standings = self.stats().standings(self.roster());
        self.roster()
            .iter()
            .map(|(id, player)| PlayerRow {
                id,
                name: player.name.clone(),
                side: player.side,
                role: player.role,
                connected: player.connected,
                health: player.health,
                mod_sync: player.mod_sync,
                is_commander: player
                    .side
                    .is_some_and(|side| self.office(side).is_commander(id)),
                is_host: self.meta().host == Some(id),
                score: self.stats().score(id),
                standing: standings.get(&id).copied(),
            })
            .collect()
    }

    /// Seats whose mods are not synced, when the campaign has mods.
    fn unsynced(&self) -> Vec<PlayerId> {
        if self.meta().settings.mods.is_empty() {
            return Vec::new();
        }
        self.roster()
            .iter()
            .filter(|(_, player)| {
                player
                    .mod_sync
                    .is_none_or(|sync| sync.status != SyncStatus::Synced)
            })
            .map(|(id, _)| id)
            .collect()
    }
}

/// Counts items as a `u32`.
fn count<T>(items: impl Iterator<Item = T>) -> u32 {
    u32::try_from(items.count()).unwrap_or(u32::MAX)
}
