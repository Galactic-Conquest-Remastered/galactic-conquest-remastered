//! Ported spec (server/src/game/spec/properties): seeded random command sequences keep every invariant.

mod support;

use std::collections::{BTreeMap, BTreeSet};

use gc_content::{Balance, PerSide, PlanetId, Side};
use gc_domain::{
    Actor, Campaign, Command, Contest, HostStatus, Phase, PlayerId, PlayerStat, Report, Settings, Viewer,
};
use rand::{Rng as _, SeedableRng as _};
use rand_chacha::ChaCha8Rng;
use serde_json::{Map, Value, json};
use support::{Driver, Options, seat};

/// Random campaigns per run.
const SEEDS: u64 = 40;
/// Commands per campaign.
const STEPS: usize = 200;

/// What the runs reached, so the suite proves it is not vacuous.
#[derive(Debug, Default)]
struct Reached {
    accepted: u32,
    battles: u32,
    purchases: u32,
    turns: u32,
    gameovers: u32,
}

impl Reached {
    /// Adds another step's counts.
    fn add(&mut self, other: &Reached) {
        self.accepted += other.accepted;
        self.battles += other.battles;
        self.purchases += other.purchases;
        self.turns += other.turns;
        self.gameovers += other.gameovers;
    }
}

/// One element of a non-empty slice.
fn pick<'a, T>(rng: &mut ChaCha8Rng, items: &'a [T]) -> &'a T {
    &items[rng.random_range(0..items.len())]
}

/// A random campaign derived from the seed, started.
fn random_campaign(rng: &mut ChaCha8Rng) -> Driver {
    let galaxy = *pick(rng, &["spec-line", "spec-bonus", "duel", "classic"]);
    let per_side = rng.random_range(1..=4);
    let seats = (0..per_side * 2)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let capital = galaxy == "spec-line" && rng.random_bool(0.5);
    let modes = ["count", "unlock"];
    let settings = json!({
        "galaxyId": galaxy,
        "winCondition": if capital { "capital" } else { "all-planets" },
        "gameplay": {
            "startingUnits": *pick(rng, &[0.0, 0.5, 1.0, 3.0, 8.0]),
            "turnSeconds": *pick(rng, &[0, 30, 600]),
            "maxShips": rng.random_range(1..=4),
            "modes": { "reinforcement": *pick(rng, &modes), "vehicle": *pick(rng, &modes), "hero": *pick(rng, &modes) },
            "elections": { "petitionMinimum": rng.random_range(1..=3), "ballotSeconds": 5 },
        },
    });
    let mut d = Driver::lobby(&Options {
        settings,
        seats,
        seed: rng.random(),
        ..Options::default()
    });
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::default(),
        },
    );
    d
}

/// A random command, mostly plausible, sometimes nonsense.
fn random_command(d: &Driver, rng: &mut ChaCha8Rng) -> (Actor, Command) {
    let campaign = &d.campaign;
    let seats: Vec<u32> = campaign
        .roster()
        .iter()
        .map(|(id, _)| id.get())
        .chain([0, 1, 77])
        .collect();
    let side = *pick(rng, &Side::BOTH);
    let commander = campaign
        .office(side)
        .commander()
        .map_or(*pick(rng, &seats), PlayerId::get);
    let ships: Vec<_> = campaign.board().fleet(side).ships().to_vec();
    let planets: Vec<PlanetId> = campaign
        .snapshot()
        .galaxy
        .planets()
        .iter()
        .map(|planet| planet.id().clone())
        .collect();
    let ship = if ships.is_empty() {
        gc_domain::ShipId::new(1)
    } else {
        pick(rng, &ships).id
    };
    let from = ships
        .iter()
        .find(|row| row.id == ship)
        .and_then(|row| row.planet.clone());
    let neighbours: Vec<PlanetId> = planets
        .iter()
        .filter(|to| {
            from.as_ref().is_some_and(|from| {
                campaign
                    .snapshot()
                    .galaxy
                    .adjacent(from.as_str(), to.as_str())
            })
        })
        .cloned()
        .collect();
    let to = if !neighbours.is_empty() && rng.random_bool(0.8) {
        pick(rng, &neighbours).clone()
    } else {
        pick(rng, &planets).clone()
    };
    let items: Vec<String> = campaign.snapshot().catalogs[side]
        .items
        .iter()
        .map(|item| item.id().as_str().to_owned())
        .collect();
    let item = Driver::slug(pick(rng, &items));
    let any_seat = PlayerId::new(*pick(rng, &seats));
    let roll = rng.random_range(0..100);
    if let Phase::Battle { fight, .. } = &campaign.turn().phase
        && roll < 40
    {
        let winner = if rng.random_bool(0.65) {
            fight.attacker
        } else {
            fight.defender
        };
        let players = seats
            .iter()
            .take(rng.random_range(0..4))
            .map(|id| PlayerStat {
                player: PlayerId::new(*id),
                kills: Some(rng.random_range(0..10)),
                assists: None,
                eliminations: rng.random_range(0..20),
                deaths: rng.random_range(0..20),
                score: Some(rng.random_range(0..5000)),
                placement: None,
            })
            .collect();
        let actor = if rng.random_bool(0.5) {
            Actor::System
        } else {
            Actor::Player(PlayerId::new(0))
        };
        return (
            actor,
            Command::ReportBattle {
                winner,
                report: Report {
                    players,
                    ..Report::default()
                },
            },
        );
    }
    let as_commander = Actor::Player(PlayerId::new(commander));
    match roll % 20 {
        0..=3 => (as_commander, Command::SetOrder { ship, to }),
        4 | 5 => (as_commander, Command::ConfirmTurn),
        6 => (as_commander, Command::SkipTurn),
        7 | 8 => (as_commander, Command::BuyItem { item }),
        9 => (
            as_commander,
            Command::BuyShip {
                planet: pick(rng, &planets).clone(),
            },
        ),
        10 if rng.random_bool(0.25) => (Actor::Player(any_seat), Command::ClearShopVote),
        10 => (Actor::Player(any_seat), Command::ShopVote { item }),
        11 => (Actor::Player(any_seat), Command::FleetVote { ship, to }),
        12 => (Actor::Player(any_seat), Command::CallElection),
        13 => (Actor::Player(any_seat), Command::Stand),
        14 => (
            Actor::Player(any_seat),
            Command::CastBallot {
                candidate: PlayerId::new(*pick(rng, &seats)),
            },
        ),
        15 => (
            Actor::System,
            Command::Presence {
                player: any_seat,
                connected: rng.random_bool(0.7),
            },
        ),
        16 => (Actor::System, Command::Tick),
        17 => (
            Actor::Player(any_seat),
            Command::Kick {
                player: PlayerId::new(*pick(rng, &seats)),
            },
        ),
        18 => (as_commander, Command::ReopenTurn),
        _ => (
            Actor::System,
            Command::SetBattleHost(HostStatus::Ready {
                server_id: "srv".into(),
            }),
        ),
    }
}

/// One random step: usually one command, sometimes a host or server disruption.
fn random_step(d: &Driver, rng: &mut ChaCha8Rng) -> Vec<(Actor, Command)> {
    if rng.random_bool(0.12) {
        disruptive_step(d, rng)
    } else {
        vec![random_command(d, rng)]
    }
}

/// A host or server step from the review: commander kicks and moves, a late join the way gc-server sends it,
/// a mid-game settings edit, or a re-sent battle report.
fn disruptive_step(d: &Driver, rng: &mut ChaCha8Rng) -> Vec<(Actor, Command)> {
    let host = Actor::Player(PlayerId::new(0));
    let side = *pick(rng, &Side::BOTH);
    let commander = d.campaign.office(side).commander().unwrap_or(PlayerId::new(1));
    match rng.random_range(0..5) {
        0 => vec![(host, Command::Kick { player: commander })],
        1 => {
            let to = *pick(rng, &[Some(side.opponent()), None]);
            vec![(host, Command::AssignSide { player: commander, side: to })]
        }
        2 => late_join_burst(rng),
        3 => vec![(host, Command::EditSettings { patch: random_patch(rng) })],
        _ => match &d.campaign.turn().phase {
            Phase::Battle { fight, .. } => {
                let report = Command::ReportBattle { winner: fight.defender, report: Report::default() };
                vec![(Actor::System, report.clone()), (Actor::System, report)]
            }
            _ => vec![(Actor::System, Command::Tick)],
        },
    }
}

/// One to three late joins the way gc-server sends them: each `Join` then `Presence{false}`, then every socket opens.
fn late_join_burst(rng: &mut ChaCha8Rng) -> Vec<(Actor, Command)> {
    let first = rng.random_range(100..140);
    let ids: Vec<PlayerId> = (first..first + rng.random_range(1..=3)).map(PlayerId::new).collect();
    let joins = ids.iter().flat_map(|id| {
        [
            (Actor::Player(*id), Command::Join { name: format!("L{}", id.get()) }),
            (Actor::System, Command::Presence { player: *id, connected: false }),
        ]
    });
    let connects = ids.iter().map(|id| (Actor::System, Command::Presence { player: *id, connected: true }));
    joins.chain(connects).collect()
}

/// A host settings patch: settings that stay editable after the start, and locked ones.
fn random_patch(rng: &mut ChaCha8Rng) -> Map<String, Value> {
    let value = match rng.random_range(0..13) {
        0 => json!({ "maxPlayers": *pick(rng, &[2, 4, 6, 40]) }),
        1 => json!({ "lateJoin": *pick(rng, &["auto-balance", "player-chooses"]) }),
        2 => json!({ "battleSize": *pick(rng, &["vanilla", "custom"]) }),
        3 => json!({ "gameplay": { "turnSeconds": *pick(rng, &[0, 30, 600]) } }),
        4 => json!({ "shopEnabled": rng.random_bool(0.5) }),
        5 => json!({ "gameplay": { "priceMultiplier": *pick(rng, &[0.5, 1.0, 2.5]) } }),
        6 => json!({ "botAim": *pick(rng, &[0, 3, 6]), "enemyBotAim": *pick(rng, &[0, 3, 6]) }),
        7 => json!({ "aiIncomePercent": *pick(rng, &[100, 250, 500]) }),
        8 => json!({ "botFillTeams": rng.random_bool(0.5), "botFillCapacity": rng.random_bool(0.5) }),
        9 => json!({ "allowAiReinforcements": rng.random_bool(0.5), "comebackAfterLosses": *pick(rng, &[0, 1, 3]) }),
        10 => json!({ "gameplay": { "respawnTurns": *pick(rng, &[0, 1, 3]), "lossReward": *pick(rng, &[0.0, 0.4, 1.0]) } }),
        11 => json!({ "gameplay": { "elections": { "immunityTurns": *pick(rng, &[0, 2, 5]), "quorumPercent": *pick(rng, &[0, 50, 100]) } } }),
        _ => json!({ "expandedMaps": rng.random_bool(0.5) }),
    };
    value.as_object().cloned().unwrap_or_default()
}

/// Office, side cap, ballot, and save invariants from the review.
fn review_issues(campaign: &Campaign) -> Vec<String> {
    let mut out = Vec::new();
    let running = matches!(campaign.turn().phase, Phase::Planning { .. } | Phase::Battle { .. });
    let cap = usize::try_from(campaign.meta().settings.max_players / 2).unwrap();
    for side in Side::BOTH {
        let active = campaign.roster().active(side);
        if running && !active.is_empty() && campaign.office(side).commander().is_none() {
            out.push(format!("side {side} has connected players and no commander"));
        }
        if active.len() > cap {
            out.push(format!("side {side} has {} connected players over the cap {cap}", active.len()));
        }
        if let Contest::Ballot { candidates, .. } = campaign.office(side).contest() {
            let strangers: Vec<_> = candidates
                .iter()
                .filter(|id| !campaign.roster().get(**id).is_some_and(|player| player.plays_on(side)))
                .collect();
            if !strangers.is_empty() {
                out.push(format!("side {side}'s ballot lists non-members {strangers:?}"));
            }
        }
    }
    let saved = serde_json::to_value(campaign).expect("the campaign serializes");
    if serde_json::from_value::<Campaign>(saved).ok().as_ref() != Some(campaign) {
        out.push("a save round trip changes the campaign".to_owned());
    }
    out
}

/// Settings an accepted edit changed after the start other than the ones that stay editable, and shops left on old prices.
fn locked_settings_issues(before: &Campaign, after: &Campaign, command: &Command) -> Vec<String> {
    if before.turn().phase == Phase::Lobby || !matches!(command, Command::EditSettings { .. }) {
        return Vec::new();
    }
    let was = &before.meta().settings;
    let locked_rules = |rules: &Balance| {
        let free = Balance::default();
        Balance {
            loss_reward: free.loss_reward,
            defend_reward: free.defend_reward,
            conquer_percent: free.conquer_percent,
            turn_seconds: free.turn_seconds,
            respawn_turns: free.respawn_turns,
            elections: free.elections,
            ..rules.without_prices()
        }
    };
    let editable = Settings {
        name: was.name.clone(),
        max_players: was.max_players,
        battle_size: was.battle_size,
        late_join: was.late_join,
        bot_fill_teams: was.bot_fill_teams,
        bot_fill_capacity: was.bot_fill_capacity,
        allow_ai_reinforcements: was.allow_ai_reinforcements,
        bot_aim: was.bot_aim,
        enemy_bot_aim: was.enemy_bot_aim,
        ai_income_percent: was.ai_income_percent,
        comeback_after_losses: was.comeback_after_losses,
        gameplay: locked_rules(&after.meta().settings.gameplay),
        ..after.meta().settings.clone()
    };
    let locked = Settings { gameplay: locked_rules(&was.gameplay), ..was.clone() };
    let mut out = Vec::new();
    if editable != locked {
        out.push(format!("{command:?} changed a locked setting after the start"));
    }
    let mut repriced = after.snapshot().clone();
    repriced.reprice(&after.meta().settings);
    if repriced != *after.snapshot() {
        out.push(format!("{command:?} left the shops priced from the old settings"));
    }
    out
}

/// Every state-level invariant violation.
fn state_issues(campaign: &Campaign) -> Vec<String> {
    let mut out = review_issues(campaign);
    let max = usize::try_from(campaign.meta().settings.gameplay.max_ships).unwrap();
    for side in Side::BOTH {
        let ships = campaign.board().fleet(side).ships();
        let ids: BTreeSet<_> = ships.iter().map(|ship| ship.id).collect();
        let at: Vec<_> = ships
            .iter()
            .filter_map(|ship| ship.planet.clone())
            .collect();
        if ids.len() != ships.len() {
            out.push(format!("{side} has duplicate ship ids"));
        }
        if at.iter().collect::<BTreeSet<_>>().len() != at.len() {
            out.push(format!("{side} stacks two ships on one planet"));
        }
        if ships.len() > max {
            out.push(format!(
                "{side} has {} ships over the cap {max}",
                ships.len()
            ));
        }
        if let Some(id) = campaign.office(side).commander()
            && !campaign
                .roster()
                .get(id)
                .is_some_and(|player| player.plays_on(side))
        {
            out.push(format!(
                "office {side} points at {id} who does not play on it"
            ));
        }
        // The lone connected player commands, unless an offline teammate inside the disconnect grace still holds it.
        let held_offline = campaign.office(side).commander().is_some_and(|holder| {
            campaign.roster().get(holder).is_some_and(|player| player.plays_on(side) && !player.connected)
        });
        if let [only] = campaign.roster().active(side).as_slice()
            && campaign.office(side).commander() != Some(*only)
            && !held_offline
            && matches!(campaign.turn().phase, Phase::Planning { .. } | Phase::Battle { .. })
        {
            out.push(format!(
                "one-player side {side} is not commanded by its player"
            ));
        }
    }
    if !matches!(campaign.turn().phase, Phase::Battle { .. }) {
        let a: BTreeSet<_> = campaign
            .board()
            .fleet(Side::A)
            .ships()
            .iter()
            .filter_map(|ship| ship.planet.clone())
            .collect();
        if campaign
            .board()
            .fleet(Side::B)
            .ships()
            .iter()
            .filter_map(|ship| ship.planet.as_ref())
            .any(|planet| a.contains(planet))
        {
            out.push("ships of both sides rest on one planet outside a battle".to_owned());
        }
    }
    for planet in campaign.snapshot().galaxy.planets() {
        if !planet.capturable() && campaign.board().owner(planet.id().as_str()).is_some() {
            out.push(format!("waypoint {} has an owner", planet.id()));
        }
    }
    let viewers: Vec<Viewer> = campaign
        .roster()
        .iter()
        .map(|(id, _)| Viewer::Seat(id))
        .chain([Viewer::Spectator])
        .collect();
    for viewer in viewers {
        let view = campaign.view(viewer, gc_domain::Millis::new(support::START));
        let own = view
            .you
            .as_ref()
            .and_then(|you| you.side.filter(|_| you.role == gc_domain::Role::Player));
        for side in Side::BOTH.into_iter().filter(|side| Some(*side) != own) {
            if view.fleets[side]
                .ships
                .iter()
                .any(|ship| ship.order.is_some() || ship.votes.count > 0)
            {
                out.push(format!("{viewer:?} sees {side}'s orders or votes"));
            }
        }
        if own.is_none()
            && (view.shop.is_some() || view.election.is_some() || view.my_vote.is_some())
        {
            out.push(format!(
                "{viewer:?} without a side sees a shop, election, or vote"
            ));
        }
    }
    out
}

/// Transition invariants from `before` to `after` for an accepted command.
fn transition_issues(before: &Campaign, after: &Campaign, command: &Command) -> Vec<String> {
    let mut out = Vec::new();
    // Battles pay, and so does turn resolution, where a neutral world taken on arrival pays its conquer credit.
    let paying = matches!(
        command,
        Command::ReportBattle { .. }
            | Command::Surrender
            | Command::ConfirmTurn
            | Command::SkipTurn
            | Command::Tick
    );
    for side in Side::BOTH {
        let (was, now) = (
            before.economy(side).credits(),
            after.economy(side).credits(),
        );
        if now > was && !paying {
            out.push(format!("{command:?} raised {side} credits"));
        }
        let spending = matches!(command, Command::BuyItem { .. } | Command::BuyShip { .. });
        if now < was && !spending {
            out.push(format!("{command:?} lowered {side} credits"));
        }
    }
    let resolving = matches!(
        command,
        Command::ConfirmTurn | Command::SkipTurn | Command::Tick | Command::ReportBattle { .. }
    );
    let owners = |campaign: &Campaign| {
        campaign
            .board()
            .owners()
            .map(|(id, owner)| (id.clone(), owner))
            .collect::<BTreeMap<_, _>>()
    };
    if !resolving && owners(before) != owners(after) {
        out.push(format!("{command:?} changed ownership outside resolution"));
    }
    if after.turn().number < before.turn().number
        || after.stats().history().len() < before.stats().history().len()
    {
        out.push(format!("{command:?} went backwards"));
    }
    if before.winner().is_some()
        && (before.board() != after.board() || before.economy(Side::A) != after.economy(Side::A))
    {
        out.push(format!("{command:?} changed the board after game over"));
    }
    out
}

/// Seeded random play, review disruptions included, keeps every invariant.
#[test]
fn seeded_random_command_sequences_keep_every_invariant_and_rejections_change_nothing() {
    let mut reached = Reached::default();
    for seed in 1..=SEEDS {
        let mut rng = ChaCha8Rng::seed_from_u64(seed * 7919);
        let mut d = random_campaign(&mut rng);
        assert_eq!(
            state_issues(&d.campaign),
            Vec::<String>::new(),
            "seed {seed} at start"
        );
        for step in 0..STEPS {
            if rng.random_bool(0.2) {
                d.advance(*pick(&mut rng, &[1, 999, 5_000, 30_000, 600_000]));
            }
            for (actor, command) in random_step(&d, &mut rng) {
                let shown = format!("seed {seed} step {step}: {actor:?} {command:?}");
                reached.add(&apply_checked(&mut d, (actor, command), &shown));
            }
        }
    }
    assert!(
        reached.battles > 20 && reached.purchases > 50 && reached.turns > 100,
        "the runs are too tame: {reached:?}"
    );
}

/// Sends one command and returns what it reached; a rejection must change nothing, and an accepted command
/// must keep every invariant.
fn apply_checked(d: &mut Driver, (actor, command): (Actor, Command), shown: &str) -> Reached {
    let before = d.campaign.clone();
    if d.send(actor, command.clone()).is_err() {
        assert_eq!(d.campaign, before, "{shown} was rejected but changed the campaign");
        return Reached::default();
    }
    let reached = Reached {
        accepted: 1,
        battles: u32::from(d.campaign.stats().history().len() > before.stats().history().len()),
        purchases: u32::from(matches!(command, Command::BuyItem { .. } | Command::BuyShip { .. })),
        turns: d.campaign.turn().number - before.turn().number,
        gameovers: u32::from(d.campaign.winner().is_some() && before.winner().is_none()),
    };
    let issues = [
        transition_issues(&before, &d.campaign, &command),
        locked_settings_issues(&before, &d.campaign, &command),
        state_issues(&d.campaign),
    ]
    .concat();
    assert!(issues.is_empty(), "{shown}: {issues:?}");
    reached
}

/// The generator and the rules are deterministic per seed.
#[test]
fn the_same_seed_replays_to_the_same_campaign() {
    let run = || {
        let mut rng = ChaCha8Rng::seed_from_u64(424_242);
        let mut d = random_campaign(&mut rng);
        for _ in 0..STEPS {
            for (actor, command) in random_step(&d, &mut rng) {
                let _ = d.send(actor, command);
            }
        }
        d.campaign
    };
    assert_eq!(run(), run());
}
