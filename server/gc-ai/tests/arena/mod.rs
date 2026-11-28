//! Self-play arena: two AI commanders play a whole campaign through the real rules, battles decided by a seeded coin.

#![allow(dead_code, reason = "each test file uses a different subset of the arena")]

pub mod legacy;

use gc_content::{Content, PerSide, Side};
use gc_domain::{Actor, BotDifficulty, Command, Cx, Event, Phase, PlayerId, Report};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

use crate::support::{self, Driver, Options, seat};

/// Turns after which an unfinished campaign counts as a draw.
pub const TURN_CAP: u32 = 200;

/// Who commands a side.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Commander {
    /// The strategic AI at a difficulty level.
    Ai(BotDifficulty),
    /// The planner gc-ai shipped before the strategic AI.
    Legacy,
}

/// A campaign setup: galaxy and win rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Setup {
    /// Galaxy id.
    pub galaxy: &'static str,
    /// Win rule (`all-planets` or `capital`).
    pub win: &'static str,
}

/// Results of `hero` against `villain` over a series; a campaign that hits the turn cap goes to the side
/// owning more planets (adjudication), and to neither when they own as many.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Record {
    /// Hero wins, outright or on planets.
    pub wins: u32,
    /// Villain wins, outright or on planets.
    pub losses: u32,
    /// Capped campaigns with equal planets.
    pub draws: u32,
    /// Campaigns won outright by the win rule, by either side.
    pub finished: u32,
}

/// How one campaign ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ending {
    /// The winner, outright or on planets at the cap.
    pub winner: Option<Side>,
    /// True when the win rule ended it before the cap.
    pub finished: bool,
}

impl Record {
    /// The hero's share of campaigns, counting a draw as half.
    #[must_use]
    pub fn score(&self) -> f64 {
        let games = f64::from(self.wins + self.losses + self.draws);
        (f64::from(self.wins) + 0.5 * f64::from(self.draws)) / games.max(1.0)
    }
}

/// A singleplayer campaign whose host stepped off its side, so the AI commands both sides.
#[must_use]
pub fn ai_vs_ai(setup: Setup, seed: u64) -> Driver {
    let options = Options {
        seats: vec![seat(0, Side::A)],
        singleplayer: true,
        settings: serde_json::json!({ "galaxyId": setup.galaxy, "winCondition": setup.win }),
        seed,
        ..Options::default()
    };
    let mut driver = Driver::started(&options);
    driver.player(0, Command::AssignSide { player: PlayerId::new(0), side: None }).expect("the host steps off its side");
    driver
}

/// Plays `games` campaigns of `hero` against `villain`, swapping sides every game.
#[must_use]
pub fn series(setup: Setup, hero: Commander, villain: Commander, games: u64) -> Record {
    let content = support::content();
    let mut record = Record::default();
    for seed in 0..games {
        let hero_side = if seed % 2 == 0 { Side::A } else { Side::B };
        let commanders = PerSide::from_fn(|side| if side == hero_side { hero } else { villain });
        let ending = play(setup, seed, commanders, &content);
        record.finished += u32::from(ending.finished);
        match ending.winner {
            Some(side) if side == hero_side => record.wins += 1,
            Some(_) => record.losses += 1,
            None => record.draws += 1,
        }
    }
    record
}

/// Plays one campaign to a win or the turn cap.
pub fn play(setup: Setup, seed: u64, commanders: PerSide<Commander>, content: &Content) -> Ending {
    let mut driver = ai_vs_ai(setup, seed);
    let mut rngs = PerSide::from_fn(|side| ChaCha8Rng::seed_from_u64(seed * 2 + u64::from(side == Side::B)));
    let mut coin = ChaCha8Rng::seed_from_u64(seed ^ 0x5eed);
    while driver.campaign.turn().number <= TURN_CAP {
        match &driver.campaign.turn().phase {
            Phase::Planning { .. } => {
                for side in Side::BOTH {
                    if matches!(driver.campaign.turn().phase, Phase::Planning { .. }) && !driver.campaign.orders(side).done() {
                        command_turn(&mut driver, side, commanders[side], &mut rngs[side], content);
                    }
                }
            }
            Phase::Battle { fight, .. } => {
                let winner = if coin.random::<bool>() { fight.attacker } else { fight.defender };
                driver.system(Command::ReportBattle { winner, report: Report::default() }).expect("the server reports the battle");
            }
            _ => break,
        }
    }
    match driver.campaign.winner() {
        Some(winner) => Ending { winner: Some(winner), finished: true },
        None => Ending { winner: planet_leader(&driver), finished: false },
    }
}

/// The side owning more planets, if they differ.
fn planet_leader(driver: &Driver) -> Option<Side> {
    let owned = |side: Side| driver.campaign.board().owners().filter(|(_, owner)| *owner == Some(side)).count();
    match owned(Side::A).cmp(&owned(Side::B)) {
        std::cmp::Ordering::Greater => Some(Side::A),
        std::cmp::Ordering::Less => Some(Side::B),
        std::cmp::Ordering::Equal => None,
    }
}

/// Plans and sends one side's turn; every planned command must apply.
pub fn command_turn(driver: &mut Driver, side: Side, commander: Commander, rng: &mut ChaCha8Rng, content: &Content) -> Vec<Event> {
    let commands = {
        let mut cx = Cx { now: driver.now(), rng, content };
        match commander {
            Commander::Ai(level) => gc_ai::Opponent::new(level).plan(&driver.campaign, side, &mut cx),
            Commander::Legacy => legacy::plan_turn(&driver.campaign, side, &mut cx),
        }
    };
    let mut events = Vec::new();
    for command in commands {
        let shown = format!("{command:?}");
        events.extend(driver.send(Actor::Ai(side), command).unwrap_or_else(|reject| panic!("planned {shown} was rejected: {reject}")));
    }
    events
}
