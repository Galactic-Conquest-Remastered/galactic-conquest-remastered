//! Writes and checks the JSON fixtures the TypeScript client's wire types are tested against.
//!
//! Every view comes from campaigns driven through the real rules. `GC_WRITE_FIXTURES=1` rewrites
//! `client/src/net/wire/fixtures/`; otherwise the test fails when a committed fixture differs.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use gc_content::{Content, ContentFiles, PerSide, PlanetId, Side, Slug, Source, TextFile};
use gc_domain::{
    Actor, CallBlock, Campaign, Command, Cx, Event, HandOverBlock, Health, HealthStatus, HostStatus, Hosting, Millis, ModEntry, ModSync,
    PhaseName, Play, PlayerId, PlayerStat, Reject, Report, Settings, ShipId, ShopItemView, SyncStatus, Viewer,
};
use gc_protocol::{
    BattleTicket, CampaignList, ChatChannel, ChatLine, ChatRefusal, ClientMsg, CloseReason, ContentProblem, ErrorBody, FactionList, FactionSummary, GalaxyList,
    GalaxySummary, HostSession, HostStatus as AuthStatus, HostingMode, Info, InfoFaction, InfoGalaxy, JoinRequest, JoinResponse,
    LoginFinish, LoginFinished, LoginStart, LoginStarted, RegisterFinish, RegisterStart, RegisterStarted, SaveAction, SaveList, SaveSummary, SavesRequest, SeatProof, ServerMsg,
    PROTOCOL_VERSION, playback_ms,
};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde::Serialize;
use serde_json::{Value, json};

/// Wall clock every scenario starts at.
const START: u64 = 1_700_000_000_000;
/// The mock roster: seat names and sides, in join order.
const SEATS: [(&str, Side); 4] = [("Dev_Rebel", Side::A), ("Dev_Empire", Side::B), ("Wedge_A", Side::A), ("Porkins_R", Side::A)];
/// The galaxy the mock screens use: classic plus a few neutral sites and shop-tied bonuses.
const MOCK_GALAXY: &str = "mock-classic";

/// Repository root.
fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Where the fixtures live.
fn fixture_dir() -> PathBuf {
    repo().join("client/src/net/wire/fixtures")
}

/// Every file in `dir` whose name ends with `suffix`, sorted by name.
fn read_files(dir: &Path, suffix: &str) -> Vec<TextFile> {
    let mut files: Vec<TextFile> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.to_string_lossy().ends_with(suffix))
        .map(|path| TextFile { name: path.file_name().unwrap().to_string_lossy().into_owned(), text: fs::read_to_string(&path).unwrap() })
        .collect();
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files
}

/// Classic with the mock-only neutral sites, lanes, and shop bonuses the dev map has always shown.
fn mock_galaxy(classic: &str) -> TextFile {
    let mut galaxy: Value = serde_json::from_str(classic).unwrap();
    galaxy["id"] = json!(MOCK_GALAXY);
    let site = |id: &str, name: &str, capturable: bool, x: f64, z: f64, look: &str, win: f64, blurb: &str| {
        let mut row = json!({
            "id": id, "name": name, "capturable": capturable, "winMultiplier": win, "lossMultiplier": 0,
            "layout": { "x": x, "z": z, "radius": 0.5, "look": look, "blurb": blurb }
        });
        if capturable {
            row["battle"] = json!({ "map": "Fondor", "gamemode": "Starfighter Assault" });
        }
        row
    };
    let planets = galaxy["planets"].as_array_mut().unwrap();
    planets.push(site("fondor", "Fondor", true, 2.2, 11.0, "city", 0.5, "Neutral shipyard. A fleet in orbit can take it without a battle."));
    planets.push(site("ord-mantell", "Ord Mantell", true, -5.2, 7.4, "desert", 0.4, "Neutral world on the Corellian lane."));
    planets.push(site("anoat", "Anoat", false, -1.6, 15.2, "rock", 0.0, "A hyperlane waypoint. Nobody holds it."));
    planets.push(site("graveyard", "Graveyard", false, 6.2, 12.4, "rock", 0.0, "Wreckage along the lane. A waypoint, not a world."));
    let bonuses = [
        ("corellia", json!({ "type": "shop-discount", "itemId": "empire-death-trooper", "percent": 10 })),
        ("sullust", json!({ "type": "shop-discount", "itemId": "star-level", "percent": 20 })),
        ("naboo", json!({ "type": "unlock", "itemId": "rebel-ewok-hunter" })),
        ("kashyyyk", json!({ "type": "grant", "itemId": "rebel-rocket-trooper", "qty": 2 })),
        ("moncala", json!({ "type": "shipyard", "percent": 10 })),
    ];
    for (planet, bonus) in bonuses {
        let row = planets.iter_mut().find(|row| row["id"] == planet).unwrap();
        let list = row.as_object_mut().unwrap().entry("bonuses").or_insert_with(|| json!([]));
        list.as_array_mut().unwrap().push(bonus);
    }
    let lanes = galaxy["lanes"].as_array_mut().unwrap();
    for (a, b) in [("corellia", "fondor"), ("fondor", "naboo"), ("corellia", "ord-mantell"), ("corellia", "anoat"), ("anoat", "sullust"), ("fondor", "graveyard"), ("graveyard", "naboo")] {
        lanes.push(json!([a, b]));
    }
    TextFile { name: format!("{MOCK_GALAXY}.galaxy.json"), text: galaxy.to_string() }
}

/// Shipped factions and galaxies plus the mock galaxy.
fn content() -> Content {
    let factions = repo().join("content/factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).unwrap();
    let mut galaxies = read_files(&repo().join("content/galaxies"), ".galaxy.json");
    galaxies.extend(read_files(&repo().join("content/test/galaxies"), ".galaxy.json"));
    let classic = galaxies.iter().find(|file| file.name == "classic.galaxy.json").unwrap().text.clone();
    galaxies.push(mock_galaxy(&classic));
    Content::load(&ContentFiles {
        builtin_galaxies: galaxies,
        builtin_factions: read_files(&factions, ".faction.json"),
        shop_rules: read("shop-rules.json"),
        weapon_tiers: read("weapon-tiers.json"),
        unlock_tiers: read("unlock-tiers.json"),
        ..ContentFiles::default()
    })
    .unwrap()
}

/// A campaign driven by commands, with its clock, random source, and state version.
#[derive(Clone)]
struct Scenario<'a> {
    campaign: Campaign,
    content: &'a Content,
    now: Millis,
    rng: ChaCha8Rng,
    version: u64,
    log: Vec<Vec<Event>>,
}

impl<'a> Scenario<'a> {
    /// A fresh lobby with the given settings over the mock defaults.
    fn new(content: &'a Content, settings: &Value) -> Self {
        let settings = Settings::from_json(settings, content).unwrap();
        let hosting = Hosting { mods_editable: true, play: Play::Pvp };
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let campaign = Campaign::new(settings, hosting, &Cx { now: Millis::new(START), rng: &mut rng, content }).unwrap();
        Self { campaign, content, now: Millis::new(START), rng, version: 1, log: Vec::new() }
    }

    /// Applies a command; a success bumps the version and logs its events.
    fn send(&mut self, actor: Actor, command: Command) -> Result<Vec<Event>, Reject> {
        let mut cx = Cx { now: self.now, rng: &mut self.rng, content: self.content };
        let events = self.campaign.handle(actor, command, &mut cx)?;
        self.version += 1;
        self.log.push(events.clone());
        Ok(events)
    }

    /// Applies a seat's command and panics when it is rejected.
    fn seat(&mut self, id: u32, command: Command) -> Vec<Event> {
        let shown = format!("{command:?}");
        self.send(Actor::Player(PlayerId::new(id)), command).unwrap_or_else(|reject| panic!("seat {id} {shown}: {reject}"))
    }

    /// Loads `save`'s game into this one, as the server does, and logs what it emitted.
    fn load(&mut self, save: &Scenario<'_>) -> Vec<Event> {
        let events = self.campaign.restore(save.campaign.clone(), "Before Hoth", self.now);
        self.log.push(events.clone());
        self.version += 1;
        events
    }

    /// Applies a server command and panics when it is rejected.
    fn system(&mut self, command: Command) -> Vec<Event> {
        let shown = format!("{command:?}");
        self.send(Actor::System, command).unwrap_or_else(|reject| panic!("system {shown}: {reject}"))
    }

    /// Moves the clock forward.
    fn advance(&mut self, millis: u64) {
        self.now = self.now.plus_millis(millis);
    }

    /// The snapshot frame seat `id` receives now.
    fn snapshot(&self, id: u32) -> ServerMsg {
        ServerMsg::Snapshot { version: self.version, view: Box::new(self.campaign.view(Viewer::Seat(PlayerId::new(id)), self.now)) }
    }

    /// The only, or first, ship of a side.
    fn ship(&self, side: Side, index: usize) -> ShipId {
        self.campaign.board().fleet(side).ships()[index].id
    }

    /// The phase name.
    fn phase(&self) -> PhaseName {
        self.campaign.turn().phase.name()
    }

    /// Sets a seat's connection health as the server would.
    fn health(&mut self, id: u32, status: HealthStatus, rtt_ms: Option<u32>, seen_ago: u64, losing_ago: Option<u64>) {
        let ago = |millis: u64| Millis::new(self.now.get() - millis);
        let health = Health { status, rtt_ms, last_seen: Some(ago(seen_ago)), losing_since: losing_ago.map(ago) };
        self.system(Command::Health { player: PlayerId::new(id), health });
    }
}

/// Mock settings: the mock galaxy, a three-ship cap, petitions callable from the first turn, and the comeback after one
/// loss, so the first battle's loser holds the bonus.
fn mock_settings(extra: &Value) -> Value {
    let mut settings = json!({
        "name": "Dev galaxy",
        "galaxyId": MOCK_GALAXY,
        "expandedMaps": false,
        "comebackAfterLosses": 1,
        "gameplay": { "maxShips": 3, "startingUnits": 6, "elections": { "immunityTurns": 0, "petitionMinimum": 2 } }
    });
    for (key, value) in extra.as_object().unwrap() {
        settings[key] = value.clone();
    }
    settings
}

/// The mock roster joined, sided, connected, with seat 0 as host.
fn lobby<'a>(content: &'a Content, extra: &Value) -> Scenario<'a> {
    let mut scenario = Scenario::new(content, &mock_settings(extra));
    for (id, (name, side)) in (0..).zip(SEATS) {
        scenario.seat(id, Command::Join { name: name.to_owned() });
        scenario.seat(id, Command::SwitchSide { side });
        scenario.system(Command::Presence { player: PlayerId::new(id), connected: true });
    }
    scenario.system(Command::BindHost { player: PlayerId::new(0) });
    scenario
}

/// A started campaign with seats 0 and 1 commanding.
fn started<'a>(content: &'a Content, extra: &Value) -> Scenario<'a> {
    let mut scenario = lobby(content, extra);
    let commanders = PerSide::new(Some(PlayerId::new(0)), Some(PlayerId::new(1)));
    scenario.seat(0, Command::Start { commanders });
    scenario
}

/// Battle stats for the four mock seats.
fn report() -> Report {
    let stat = |id: u32, kills: u32, assists: u32, deaths: u32, score: u32| PlayerStat {
        player: PlayerId::new(id),
        kills: Some(kills),
        assists: Some(assists),
        eliminations: kills + assists,
        deaths,
        score: Some(score),
        placement: None,
    };
    Report {
        duration_seconds: Some(842.0),
        players: vec![stat(0, 14, 4, 3, 7200), stat(1, 9, 3, 8, 5100), stat(2, 11, 5, 6, 6850), stat(3, 6, 4, 7, 4120)],
        used: PerSide::default(),
        bot_used: PerSide::default(),
        fight: None,
    }
}

/// Turn 1: side A attacks Naboo and the battle server is ready.
fn battle(content: &Content) -> Scenario<'_> {
    let mut scenario = started(content, &json!({}));
    let ship = scenario.ship(Side::A, 0);
    scenario.seat(0, Command::SetOrder { ship, to: PlanetId::new("naboo") });
    scenario.seat(0, Command::ConfirmTurn);
    scenario.seat(1, Command::ConfirmTurn);
    assert_eq!(scenario.phase(), PhaseName::Battle);
    scenario.system(Command::SetBattleHost(HostStatus::Ready { server_id: "mock-kyber-1".to_owned() }));
    scenario
}

/// The battle reported with `winner`, then planning turn 2.
fn after_battle<'a>(battle: &Scenario<'a>, winner: Side) -> Scenario<'a> {
    let mut scenario = battle.clone();
    scenario.advance(842_000);
    scenario.seat(0, Command::ReportBattle { winner, report: report() });
    assert_eq!(scenario.phase(), PhaseName::Planning);
    scenario
}

/// The battle won by side A, whose players and bots each lost some of one unit it holds.
fn after_losses<'a>(battle: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = battle.clone();
    let economy = scenario.campaign.economy(Side::A);
    let mut losses = report();
    losses.used[Side::A] = economy.pool().keys().take(1).map(|id| (id.as_str().to_owned(), 5)).collect();
    losses.bot_used[Side::A] = economy.bot_pool().keys().take(1).map(|id| (id.as_str().to_owned(), 6)).collect();
    scenario.advance(842_000);
    scenario.seat(0, Command::ReportBattle { winner: Side::A, report: losses });
    scenario
}

/// Turn 2 planning with a new ship, an order, teammate votes, shop votes, and a purchase.
fn planning<'a>(won: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = won.clone();
    scenario.seat(0, Command::BuyShip { planet: PlanetId::new("moncala") });
    let (lead, second) = (scenario.ship(Side::A, 0), scenario.ship(Side::A, 1));
    scenario.seat(0, Command::SetOrder { ship: lead, to: PlanetId::new("fondor") });
    scenario.seat(2, Command::FleetVote { ship: lead, to: PlanetId::new("corellia") });
    scenario.seat(3, Command::FleetVote { ship: second, to: PlanetId::new("kashyyyk") });
    let units = unit_ids(&scenario);
    scenario.seat(2, Command::ShopVote { item: units[0].clone() });
    scenario.seat(3, Command::ShopVote { item: units[units.len() - 1].clone() });
    scenario.seat(0, Command::BuyItem { item: Slug::parse("gun-tier").unwrap() });
    scenario
}

/// Unit ids in seat 0's shop that can still be voted for.
fn unit_ids(scenario: &Scenario<'_>) -> Vec<Slug> {
    let view = scenario.campaign.view(Viewer::Seat(PlayerId::new(0)), scenario.now);
    view.shop
        .unwrap()
        .items
        .into_iter()
        .filter_map(|item| match item {
            ShopItemView::Unit { id, lock_planet: None, finished: false, .. } => Some(id),
            _ => None,
        })
        .collect()
}

/// A petition on side A: seat 2 calls it and stands.
fn petition<'a>(planning: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = planning.clone();
    scenario.seat(2, Command::CallElection);
    scenario.seat(2, Command::Stand);
    scenario
}

/// The ballot the petition opens once seat 3 stands; seat 2 votes for seat 3.
fn ballot<'a>(petition: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = petition.clone();
    scenario.seat(3, Command::Stand);
    scenario.seat(2, Command::CastBallot { candidate: PlayerId::new(3) });
    scenario
}

/// The ballot after it closed.
fn ballot_closed<'a>(ballot: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = ballot.clone();
    scenario.seat(3, Command::CastBallot { candidate: PlayerId::new(3) });
    scenario.advance(31_000);
    scenario.system(Command::Tick);
    scenario
}

/// Side A's commander lapses and seat 2 takes over.
fn succession<'a>(planning: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = planning.clone();
    scenario.system(Command::Presence { player: PlayerId::new(0), connected: false });
    scenario.health(0, HealthStatus::Losing, None, 0, Some(0));
    scenario.advance(6_000);
    scenario.system(Command::Tick);
    scenario
}

/// Side A's commander hands the office to seat 2.
fn handover<'a>(planning: &Scenario<'a>) -> Scenario<'a> {
    let mut scenario = planning.clone();
    scenario.seat(0, Command::HandOver { successor: PlayerId::new(2) });
    scenario
}

/// A capital campaign side A wins by marching on Coruscant.
fn gameover(content: &Content) -> Scenario<'_> {
    let mut scenario = started(content, &json!({ "winCondition": "capital" }));
    for target in ["corellia", "kuat", "coruscant"] {
        let ship = scenario.ship(Side::A, 0);
        scenario.seat(0, Command::SetOrder { ship, to: PlanetId::new(target) });
        scenario.seat(0, Command::ConfirmTurn);
        if scenario.phase() == PhaseName::Planning {
            scenario.seat(1, Command::ConfirmTurn);
        }
        while scenario.phase() == PhaseName::Battle {
            scenario.advance(600_000);
            scenario.seat(0, Command::ReportBattle { winner: Side::A, report: report() });
        }
        if scenario.phase() == PhaseName::GameOver {
            return scenario;
        }
    }
    panic!("side A did not take Coruscant");
}

/// Every view fixture, by file name.
fn views(content: &Content) -> BTreeMap<String, ServerMsg> {
    let mut out = BTreeMap::new();
    let mut lobby = lobby(content, &json!({}));
    lobby.seat(0, Command::SetMods { mods: vec![serde_json::from_value(mod_entry()).unwrap()] });
    lobby.seat(1, Command::ReportModSync(ModSync { synced: 1, total: 1, status: SyncStatus::Synced }));
    lobby.seat(2, Command::ReportModSync(ModSync { synced: 0, total: 1, status: SyncStatus::Downloading }));
    out.insert("view-lobby-host".to_owned(), lobby.snapshot(0));
    out.insert("view-lobby-joiner".to_owned(), lobby.snapshot(2));
    let battle = battle(content);
    out.insert("view-battle".to_owned(), battle.snapshot(0));
    out.insert("view-battle-lost".to_owned(), after_battle(&battle, Side::B).snapshot(0));
    let planning = planning(&after_battle(&battle, Side::A));
    for id in 0..4 {
        out.insert(format!("view-planning-seat{id}"), planning.snapshot(id));
    }
    out.insert("view-planning-spectator".to_owned(), ServerMsg::Snapshot {
        version: planning.version,
        view: Box::new(planning.campaign.view(Viewer::Spectator, planning.now)),
    });
    let petition = petition(&planning);
    out.insert("view-petition".to_owned(), petition.snapshot(3));
    let ballot = ballot(&petition);
    out.insert("view-ballot".to_owned(), ballot.snapshot(2));
    out.insert("view-ballot-closed".to_owned(), ballot_closed(&ballot).snapshot(2));
    for (name, status, rtt, seen, losing) in [
        ("degraded", HealthStatus::Degraded, Some(445), 0, None),
        ("losing", HealthStatus::Losing, Some(490), 7_000, Some(1_500)),
        ("disconnected", HealthStatus::Disconnected, None, 16_000, Some(8_000)),
    ] {
        let mut variant = planning.clone();
        variant.health(1, status, rtt, seen, losing);
        out.insert(format!("view-cmdr-{name}"), variant.snapshot(0));
    }
    let mut lost = planning.clone();
    lost.health(0, HealthStatus::Disconnected, None, 9_000, Some(2_000));
    out.insert("view-cmdr-lost".to_owned(), lost.snapshot(0));
    out.insert("view-succession".to_owned(), succession(&planning).snapshot(2));
    out.insert("view-handover".to_owned(), handover(&planning).snapshot(2));
    let over = gameover(content);
    out.insert("view-gameover-winner".to_owned(), over.snapshot(0));
    out.insert("view-gameover-loser".to_owned(), over.snapshot(1));
    out
}

/// One mod entry for the lobby fixture.
fn mod_entry() -> Value {
    json!({ "name": "Mock Mod", "version": "1.0", "fileSize": 1024 })
}

/// One events frame per batch that shows an event kind not seen before, as side A receives it.
fn events(content: &Content) -> Vec<ServerMsg> {
    let battle = battle(content);
    let planning = planning(&after_battle(&battle, Side::A));
    let ballot = ballot_closed(&ballot(&petition(&planning)));
    let succession = succession(&planning);
    let mut left = planning.clone();
    left.seat(0, Command::Kick { player: PlayerId::new(3) });
    let mut ended = planning.clone();
    ended.system(Command::EndByHost { name: Some("Dev_Rebel".to_owned()) });
    let over = gameover(content);
    let mut loaded = planning.clone();
    loaded.load(&battle);
    // Side a's lost ship sits out a turn, then comes back as the next one opens.
    let mut returned = after_battle(&battle, Side::B);
    returned.seat(0, Command::ConfirmTurn);
    returned.seat(1, Command::ConfirmTurn);
    let bled = after_losses(&battle);
    let mut seen = Vec::new();
    let mut frames = Vec::new();
    for scenario in [&battle, &planning, &ballot, &succession, &left, &ended, &over, &loaded, &returned, &bled] {
        for (version, batch) in (1..).zip(&scenario.log) {
            let visible: Vec<Event> = batch.iter().filter(|event| event.visible_to(Some(Side::A))).cloned().collect();
            let kinds: Vec<String> = visible.iter().map(kind).collect();
            if kinds.iter().all(|kind| seen.contains(kind)) {
                continue;
            }
            seen.extend(kinds);
            let playback = playback_ms(&visible, 0);
            frames.push(ServerMsg::Events { version, events: visible, playback_ms: playback });
        }
    }
    frames
}

/// An event's wire tag.
fn kind(event: &Event) -> String {
    serde_json::to_value(event).unwrap()["type"].as_str().unwrap().to_owned()
}

/// One of every command, as the client sends them.
fn commands() -> Vec<ClientMsg> {
    let player = PlayerId::new(2);
    let ship = ShipId::new(1);
    let planet = || PlanetId::new("naboo");
    let item = || Slug::parse("rebel-rocket-trooper").unwrap();
    let mods: Vec<ModEntry> = vec![serde_json::from_value(mod_entry()).unwrap()];
    let patch = json!({ "name": "Renamed", "battleCheats": true }).as_object().unwrap().clone();
    let health = Health { status: HealthStatus::Good, rtt_ms: Some(40), last_seen: Some(Millis::new(START)), losing_since: None };
    let list = vec![
        Command::Join { name: "Dev_Rebel".to_owned() },
        Command::SwitchSide { side: Side::B },
        Command::SetCoopSide { side: Side::B },
        Command::Leave,
        Command::SetKyberIdentity { user_id: "12345".to_owned(), persona: "DevPersona".to_owned() },
        Command::ReportModSync(ModSync { synced: 1, total: 2, status: SyncStatus::Downloading }),
        Command::EditSettings { patch },
        Command::Kick { player },
        Command::Ban { player },
        Command::AssignSide { player, side: Some(Side::A) },
        Command::AssignSide { player, side: None },
        Command::SetMods { mods: mods.clone() },
        Command::Start { commanders: PerSide::new(Some(PlayerId::new(0)), None) },
        Command::PauseClock,
        Command::ResumeClock,
        Command::SetOrder { ship, to: planet() },
        Command::ClearOrder { ship },
        Command::BuyShip { planet: planet() },
        Command::BuyItem { item: item() },
        Command::ConfirmTurn,
        Command::SkipTurn,
        Command::ReopenTurn,
        Command::ShopVote { item: item() },
        Command::ClearShopVote,
        Command::FleetVote { ship, to: planet() },
        Command::HoldVote { hold: Some(true) },
        Command::HoldVote { hold: None },
        Command::CallElection,
        Command::Stand,
        Command::CastBallot { candidate: player },
        Command::HandOver { successor: player },
        Command::Surrender,
        Command::WinBattle,
        Command::ReportBattle { winner: Side::A, report: report() },
        Command::SetBattleHost(HostStatus::Starting),
        Command::SetBattleHost(HostStatus::Ready { server_id: "kyber-1".to_owned() }),
        Command::SetBattleHost(HostStatus::Failed { message: "no server".to_owned() }),
        Command::Tick,
        Command::Presence { player, connected: true },
        Command::Health { player, health },
        Command::BindHost { player },
        Command::SetServerMods { mods },
        Command::EndByHost { name: None },
        Command::Reload,
    ];
    let mut messages = vec![
        ClientMsg::Auth { player_id: player, credentials: "secret".to_owned() },
        ClientMsg::Ping { sent: 1234.5, rtt_ms: None },
        ClientMsg::Ping { sent: 1234.5, rtt_ms: Some(42) },
        ClientMsg::Chat { channel: ChatChannel::All, text: "hello there".to_owned() },
        ClientMsg::Chat { channel: ChatChannel::Team, text: "flank left".to_owned() },
    ];
    messages.extend((1..).zip(list).map(|(id, command)| ClientMsg::Command { id, command }));
    messages
}

/// Rejections the rules really return, then one of every reason.
fn rejections(content: &Content) -> Vec<ServerMsg> {
    let mut scenario = planning(&after_battle(&battle(content), Side::A));
    let lead = scenario.ship(Side::A, 0);
    let real = vec![
        scenario.send(Actor::Player(PlayerId::new(2)), Command::SetOrder { ship: lead, to: PlanetId::new("naboo") }),
        scenario.send(Actor::Player(PlayerId::new(0)), Command::ShopVote { item: Slug::parse("rebel-rocket-trooper").unwrap() }),
        scenario.send(Actor::Player(PlayerId::new(1)), Command::CallElection),
        scenario.send(Actor::Player(PlayerId::new(2)), Command::Start { commanders: PerSide::default() }),
    ];
    let mut reasons: Vec<Reject> = real.into_iter().map(|result| result.unwrap_err()).collect();
    reasons.extend(every(Reject::NotAllowed, next_reject));
    (1..).zip(reasons).map(|(id, reason)| ServerMsg::Rejected { id, reason }).collect()
}

/// Follows `next` from `first` until it ends, collecting every step.
fn every<T>(first: T, next: fn(&T) -> Option<T>) -> Vec<T> {
    let mut all = Vec::new();
    let mut current = Some(first);
    while let Some(value) = current {
        current = next(&value);
        all.push(value);
    }
    all
}

/// The reason after `reason` in the fixture list; the match has no wildcard, so a new reason does not
/// compile until it has a place in the chain.
fn next_reject(reason: &Reject) -> Option<Reject> {
    Some(match reason {
        Reject::NotAllowed => Reject::WrongPhase,
        Reject::WrongPhase => Reject::Ended,
        Reject::Ended => Reject::UnknownPlayer,
        Reject::UnknownPlayer => Reject::AlreadyJoined,
        Reject::AlreadyJoined => Reject::Full,
        Reject::Full => Reject::SideFull,
        Reject::SideFull => Reject::BadName,
        Reject::BadName => Reject::NotOnSide,
        Reject::NotOnSide => Reject::NotCommander,
        Reject::NotCommander => Reject::CommanderCannot,
        Reject::CommanderCannot => Reject::TurnEnded,
        Reject::TurnEnded => Reject::TurnOpen,
        Reject::TurnOpen => Reject::UnknownShip,
        Reject::UnknownShip => Reject::IllegalJump,
        Reject::IllegalJump => Reject::AnotherShipMoving,
        Reject::AnotherShipMoving => Reject::NoShip,
        Reject::NoShip => Reject::ShipLimit,
        Reject::ShipLimit => Reject::ShipCooldown,
        Reject::ShipCooldown => Reject::BadBuildPlanet,
        Reject::BadBuildPlanet => Reject::NotEnoughCredits,
        Reject::NotEnoughCredits => Reject::ShopDisabled,
        Reject::ShopDisabled => Reject::UnknownItem,
        Reject::UnknownItem => Reject::ItemLocked,
        Reject::ItemLocked => Reject::ItemFinished,
        Reject::ItemFinished => Reject::BadVoteTarget,
        Reject::BadVoteTarget => Reject::HandOverBlocked(HandOverBlock::Election),
        Reject::HandOverBlocked(HandOverBlock::Election) => Reject::HandOverBlocked(HandOverBlock::WinnerWaiting),
        Reject::HandOverBlocked(HandOverBlock::WinnerWaiting) => Reject::BadSuccessor,
        Reject::BadSuccessor => Reject::ElectionBlocked(CallBlock::Active),
        Reject::ElectionBlocked(CallBlock::Active) => Reject::ElectionBlocked(CallBlock::TeamTooSmall),
        Reject::ElectionBlocked(CallBlock::TeamTooSmall) => Reject::ElectionBlocked(CallBlock::Immunity),
        Reject::ElectionBlocked(CallBlock::Immunity) => Reject::ElectionBlocked(CallBlock::Cooldown),
        Reject::ElectionBlocked(CallBlock::Cooldown) => Reject::ElectionBlocked(CallBlock::TooLate),
        Reject::ElectionBlocked(CallBlock::TooLate) => Reject::NoPetition,
        Reject::NoPetition => Reject::NoBallot,
        Reject::NoBallot => Reject::NotACandidate,
        Reject::NotACandidate => Reject::BadIdentity,
        Reject::BadIdentity => Reject::IdentityTaken,
        Reject::IdentityTaken => Reject::BadModSync,
        Reject::BadModSync => Reject::BadMods("Duplicate mod".to_owned()),
        Reject::BadMods(_) => Reject::ModsLocked,
        Reject::ModsLocked => Reject::BadSettings("Unknown galaxy".to_owned()),
        Reject::BadSettings(_) => Reject::SetupLocked,
        Reject::SetupLocked => Reject::NotEnoughPlayers,
        Reject::NotEnoughPlayers => Reject::BadCommanderPick,
        Reject::BadCommanderPick => Reject::NoBattle,
        Reject::NoBattle => Reject::NotAParticipant,
        Reject::NotAParticipant => Reject::BadReport,
        Reject::BadReport => Reject::NotExpired,
        Reject::NotExpired => Reject::NotSingleplayer,
        Reject::NotSingleplayer => Reject::Unreadable("missing field `planet`".to_owned()),
        Reject::Unreadable(_) => Reject::RateLimited,
        Reject::RateLimited => Reject::WaitingForPlayers,
        Reject::WaitingForPlayers => Reject::NotAlone,
        Reject::NotAlone => Reject::CheatsOff,
        Reject::CheatsOff => Reject::AiSide,
        Reject::AiSide => return None,
    })
}

/// The close reason after `reason`; exhaustive like [`next_reject`].
#[expect(clippy::trivially_copy_pass_by_ref, reason = "the step signature `every` shares with `next_reject`")]
fn next_close(reason: &CloseReason) -> Option<CloseReason> {
    Some(match reason {
        CloseReason::Unauthorized => CloseReason::Removed,
        CloseReason::Removed => CloseReason::Ended,
        CloseReason::Ended => CloseReason::Shutdown,
        CloseReason::Shutdown => CloseReason::Flood,
        CloseReason::Flood => CloseReason::AuthTimeout,
        CloseReason::AuthTimeout => CloseReason::Unavailable,
        CloseReason::Unavailable => CloseReason::BadMessage,
        CloseReason::BadMessage => CloseReason::Replaced,
        CloseReason::Replaced => return None,
    })
}

/// The chat refusal after `reason`; exhaustive like [`next_reject`].
#[expect(clippy::trivially_copy_pass_by_ref, reason = "the step signature `every` shares with `next_reject`")]
fn next_refusal(reason: &ChatRefusal) -> Option<ChatRefusal> {
    Some(match reason {
        ChatRefusal::RateLimited => ChatRefusal::Empty,
        ChatRefusal::Empty => ChatRefusal::TooLong,
        ChatRefusal::TooLong => ChatRefusal::NoTeam,
        ChatRefusal::NoTeam => return None,
    })
}

/// One all-chat line and one team line, as a reader on side `a` gets them.
fn chat_lines() -> Vec<ChatLine> {
    let line = |seq, channel, side, text: &str| ChatLine {
        seq,
        at: Millis::new(START + seq * 1000),
        channel,
        side,
        player: Some(PlayerId::new(0)),
        name: "Dev_Rebel".to_owned(),
        text: text.to_owned(),
    };
    let notice = ChatLine { player: None, ..line(3, ChatChannel::All, None, "tried to join, but their app is out of date") };
    vec![line(1, ChatChannel::All, Some(Side::A), "gg"), line(2, ChatChannel::Team, Some(Side::A), "hold Hoth"), notice]
}

/// The small frames: welcome, ack, pong, chat, every chat refusal, and every close reason.
fn misc() -> Vec<ServerMsg> {
    let mut frames = vec![
        ServerMsg::welcome(PlayerId::new(2)),
        ServerMsg::Ack { id: 7 },
        ServerMsg::Pong { sent: 1234.5, server_time: Millis::new(START) },
        ServerMsg::Chat { lines: chat_lines() },
    ];
    frames.extend(every(ChatRefusal::RateLimited, next_refusal).into_iter().map(|reason| ServerMsg::ChatRefused { reason }));
    frames.extend(every(CloseReason::Unauthorized, next_close).into_iter().map(|reason| ServerMsg::Closed { reason }));
    frames
}

/// Every HTTP body, keyed by a name the TypeScript test maps to its schema.
fn http(content: &Content) -> BTreeMap<&'static str, Value> {
    let lobby = lobby(content, &json!({}));
    let settings = &lobby.campaign.meta().settings;
    let faction = |side: Side| {
        let card = &lobby.campaign.snapshot().factions[side];
        InfoFaction { id: card.id.clone(), name: card.name.clone() }
    };
    let info = Info {
        protocol: PROTOCOL_VERSION,
        name: settings.name.clone(),
        factions: PerSide::new(faction(Side::A), faction(Side::B)),
        match_id: "mock-campaign".to_owned(),
        players: 4,
        max: settings.max_players,
        phase: PhaseName::Lobby,
        join_password_required: false,
        hosting_mode: HostingMode::Local,
        play: Play::Pvp,
        mods_editable: true,
        galaxy: InfoGalaxy { name: lobby.campaign.snapshot().galaxy.name().to_owned(), planet_count: 24 },
    };
    let galaxies = GalaxyList {
        galaxies: content
            .galaxies()
            .map(|entry| GalaxySummary {
                id: entry.value.id().clone(),
                name: entry.value.name().to_owned(),
                planet_count: u32::try_from(entry.value.planets().len()).unwrap(),
                supports_capitals: entry.value.supports_capitals(),
                builtin: entry.source == Source::Builtin,
            })
            .collect(),
        errors: vec![ContentProblem { file: "broken.galaxy.json".to_owned(), messages: vec!["planets: Required".to_owned()] }],
    };
    let factions = FactionList {
        factions: content
            .factions()
            .map(|entry| FactionSummary { id: entry.value.id.clone(), name: entry.value.name.clone(), builtin: entry.source == Source::Builtin })
            .collect(),
        errors: Vec::new(),
    };
    let player = PlayerId::new(0);
    let login_finish = LoginFinish {
        login_id: "l1".to_owned(),
        finish_login_request: "fin".to_owned(),
        match_id: "mock-campaign".to_owned(),
        player_id: player,
        credentials: "secret".to_owned(),
    };
    let session = HostSession { session_key: "key".to_owned(), match_id: "mock-campaign".to_owned(), player_id: player };
    BTreeMap::from([
        ("health", json!({ "ok": true, "builtAt": 1_700_000_000_000_i64 })),
        ("info", value(&info)),
        ("campaignList", value(&CampaignList { campaigns: vec![info.clone()] })),
        ("joinRequest", value(&JoinRequest { name: "Dev_Rebel".to_owned(), password: Some("pw".to_owned()) })),
        ("joinResponse", value(&JoinResponse { match_id: "mock-campaign".to_owned(), player_id: player, credentials: "secret".to_owned() })),
        ("seatProof", value(&SeatProof { player_id: player, credentials: "secret".to_owned() })),
        ("savesRequest", value(&saves_requests(player))),
        ("saveList", value(&SaveList { saves: vec![SaveSummary { id: "s1abc".to_owned(), name: "Before Hoth".to_owned(), turn: 4, saved_at: 1_700_000_000_000 }] })),
        ("battleTicket", value(&BattleTicket { server_id: "kyber-1".to_owned(), password: "pw".to_owned(), nonce: "n1".to_owned() })),
        ("galaxyList", value(&galaxies)),
        ("galaxy", value(content.galaxy("duel").unwrap())),
        ("factionList", value(&factions)),
        ("error", value(&ErrorBody::new("join_denied", "Invalid join password"))),
        ("hostStatus", value(&AuthStatus { registered: true })),
        ("registerStart", value(&RegisterStart { user_identifier: "host".to_owned(), registration_request: "req".to_owned() })),
        ("registerStarted", value(&RegisterStarted { registration_response: "res".to_owned() })),
        ("registerFinish", value(&RegisterFinish { registration_record: "rec".to_owned() })),
        ("loginStart", value(&LoginStart { user_identifier: "host".to_owned(), start_login_request: "req".to_owned() })),
        ("loginStarted", value(&LoginStarted { login_id: "l1".to_owned(), login_response: "res".to_owned() })),
        ("loginFinish", value(&login_finish)),
        ("loginFinished", value(&LoginFinished { session })),
    ])
}

/// One saves request of every action.
fn saves_requests(player_id: PlayerId) -> Vec<SavesRequest> {
    let save_id = || "s1abc".to_owned();
    let name = || "Before Hoth".to_owned();
    [
        SaveAction::List,
        SaveAction::Create { name: name() },
        SaveAction::Overwrite { save_id: save_id(), name: name() },
        SaveAction::Rename { save_id: save_id(), name: name() },
        SaveAction::Delete { save_id: save_id() },
        SaveAction::Load { save_id: save_id() },
    ]
    .into_iter()
    .map(|action| SavesRequest { player_id, credentials: "secret".to_owned(), action })
    .collect()
}

/// Encodes a body as JSON.
fn value(body: &impl Serialize) -> Value {
    serde_json::to_value(body).unwrap()
}

/// Pretty JSON with a trailing newline.
fn pretty(value: &impl Serialize) -> String {
    serde_json::to_string_pretty(value).unwrap() + "\n"
}

/// Every fixture file and its text.
fn fixtures() -> BTreeMap<String, String> {
    let content = content();
    let mut files: BTreeMap<String, String> = views(&content).into_iter().map(|(name, frame)| (format!("{name}.json"), pretty(&frame))).collect();
    files.insert("events.json".to_owned(), pretty(&events(&content)));
    files.insert("client-messages.json".to_owned(), pretty(&commands()));
    files.insert("rejected.json".to_owned(), pretty(&rejections(&content)));
    files.insert("server-misc.json".to_owned(), pretty(&misc()));
    files.insert("http.json".to_owned(), pretty(&http(&content)));
    files
}

#[test]
fn client_messages_round_trip_through_serde() {
    for message in commands() {
        let text = serde_json::to_string(&message).unwrap();
        assert_eq!(serde_json::from_str::<ClientMsg>(&text).unwrap(), message, "{text}");
    }
}

#[test]
fn committed_fixtures_match_the_rules() {
    let dir = fixture_dir();
    let files = fixtures();
    if std::env::var("GC_WRITE_FIXTURES").as_deref() == Ok("1") {
        fs::create_dir_all(&dir).unwrap();
        for stale in read_files(&dir, ".json").into_iter().filter(|file| !files.contains_key(&file.name)) {
            fs::remove_file(dir.join(stale.name)).unwrap();
        }
        for (name, text) in &files {
            fs::write(dir.join(name), text).unwrap();
        }
        return;
    }
    let committed: BTreeMap<String, String> = read_files(&dir, ".json").into_iter().map(|file| (file.name, file.text.replace('\r', ""))).collect();
    let names: Vec<&String> = files.keys().collect();
    assert_eq!(committed.keys().collect::<Vec<_>>(), names, "fixture files differ; rerun with GC_WRITE_FIXTURES=1");
    for (name, text) in &files {
        assert!(committed[name] == *text, "{name} is stale; rerun with GC_WRITE_FIXTURES=1 and update the TypeScript wire types");
    }
}
