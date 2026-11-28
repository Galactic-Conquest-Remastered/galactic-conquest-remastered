//! Scenario harness: drives a campaign through commands only, like clients and the server would.

#![allow(dead_code, reason = "each test file uses a different subset of the harness")]

use std::fs;
use std::path::{Path, PathBuf};

use gc_content::{Content, ContentFiles, PlanetId, Side, Slug, TextFile};
use gc_domain::{Actor, Campaign, Command, Cx, Event, Hosting, Millis, Phase, PlayerId, Reject, Report, Settings, ShipId};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde_json::{Value, json};

/// Wall clock every scenario starts at.
pub const START: u64 = 1_700_000_000_000;

/// One seat to create in the lobby.
#[derive(Debug, Clone, Copy)]
pub struct Seat {
    /// Seat number.
    pub id: u32,
    /// Side to pick after joining, if any.
    pub side: Option<Side>,
}

/// Seat `id` on side `side`.
#[must_use]
pub fn seat(id: u32, side: Side) -> Seat {
    Seat { id, side: Some(side) }
}

/// Seat numbers `0..n` alternating sides a, b.
#[must_use]
pub fn alternating(n: u32) -> Vec<Seat> {
    (0..n).map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B })).collect()
}

/// Options for a scenario.
#[derive(Debug, Clone)]
pub struct Options {
    /// Partial settings over the spec defaults (galaxy `spec-line`).
    pub settings: Value,
    /// Seats that join, in order.
    pub seats: Vec<Seat>,
    /// Host seat; defaults to the first seat.
    pub host: Option<u32>,
    /// Singleplayer hosting.
    pub singleplayer: bool,
    /// Local hosting (host may edit mods).
    pub mods_editable: bool,
    /// Random seed.
    pub seed: u64,
}

impl Default for Options {
    /// Two players, one per side, host is seat 0.
    fn default() -> Self {
        Self {
            settings: json!({}),
            seats: vec![seat(0, Side::A), seat(1, Side::B)],
            host: None,
            singleplayer: false,
            mods_editable: true,
            seed: 1,
        }
    }
}

/// A campaign under test with its clock, random source, and content.
pub struct Driver {
    /// The campaign.
    pub campaign: Campaign,
    content: Content,
    now: Millis,
    rng: ChaCha8Rng,
    /// When true, a host's Start first adds IOI 7.02 if expanded maps need it.
    pub auto_ioi: bool,
}

/// Repository root.
fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Reads every file in a directory.
fn read_dir(dir: &Path) -> Vec<TextFile> {
    let mut files: Vec<TextFile> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            TextFile { name: path.file_name().unwrap().to_string_lossy().into_owned(), text: fs::read_to_string(&path).unwrap() }
        })
        .collect();
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files
}

/// Shipped factions and galaxies plus the spec galaxies and the test-only classic and duel fixtures.
#[must_use]
pub fn content() -> Content {
    content_without("")
}

/// The test content without the faction file `<faction>.faction.json`, as if a host deleted it.
#[must_use]
pub fn content_without(faction: &str) -> Content {
    let factions = repo().join("content/factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).unwrap();
    let mut galaxies = read_dir(&repo().join("content/galaxies"));
    galaxies.extend(read_dir(&repo().join("server/gc-domain/tests/galaxies")));
    galaxies.extend(read_dir(&repo().join("content/test/galaxies")));
    let dropped = format!("{faction}.faction.json");
    let faction_files = read_dir(&factions).into_iter().filter(|file| file.name != dropped).collect();
    Content::load(&ContentFiles {
        builtin_galaxies: galaxies,
        builtin_factions: faction_files,
        shop_rules: read("shop-rules.json"),
        weapon_tiers: read("weapon-tiers.json"),
        unlock_tiers: read("unlock-tiers.json"),
        ..ContentFiles::default()
    })
    .unwrap()
}

/// Merges `patch` over `base` one level deep.
fn merged(base: Value, patch: &Value) -> Value {
    let mut base = base;
    if let (Some(target), Some(source)) = (base.as_object_mut(), patch.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

impl Driver {
    /// A lobby with the given seats joined the way gc-server joins them (offline until the socket opens),
    /// connected, sides picked, and the host bound.
    #[must_use]
    pub fn lobby(options: &Options) -> Driver {
        let content = content();
        let settings = Settings::from_json(&merged(json!({ "galaxyId": "spec-line" }), &options.settings), &content).unwrap();
        let hosting = Hosting { mods_editable: options.mods_editable, singleplayer: options.singleplayer };
        let mut rng = ChaCha8Rng::seed_from_u64(options.seed);
        let campaign = {
            let cx = Cx { now: Millis::new(START), rng: &mut rng, content: &content };
            Campaign::new(settings, hosting, &cx).unwrap()
        };
        let mut driver = Driver { campaign, content, now: Millis::new(START), rng, auto_ioi: true };
        for seat in &options.seats {
            driver.join_offline(seat.id).unwrap_or_else(|reject| panic!("arrange step rejected: join {}: {reject}", seat.id));
            driver.presence(seat.id, true);
            if let Some(side) = seat.side {
                driver.ok(seat.id, Command::SwitchSide { side });
            }
        }
        if let Some(host) = options.host.or_else(|| options.seats.first().map(|seat| seat.id)) {
            driver.system(Command::BindHost { player: PlayerId::new(host) }).unwrap();
        }
        driver
    }

    /// A started campaign with planning turn 1 open.
    #[must_use]
    pub fn started(options: &Options) -> Driver {
        let mut driver = Driver::lobby(options);
        let host = driver.host();
        driver.ok(host.get(), Command::Start { commanders: gc_content::PerSide::default() });
        driver
    }

    /// Sends a command as `actor`.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn send(&mut self, actor: Actor, command: Command) -> Result<Vec<Event>, Reject> {
        if matches!(command, Command::Start { .. }) && self.auto_ioi && self.campaign.meta().host.is_some_and(|host| actor == Actor::Player(host)) {
            self.add_ioi_for_expanded_maps();
        }
        let mut cx = Cx { now: self.now, rng: &mut self.rng, content: &self.content };
        self.campaign.handle(actor, command, &mut cx)
    }

    /// Adds IOI 7.02 to the mod list before a start with expanded maps on, as a real host's collection would.
    fn add_ioi_for_expanded_maps(&mut self) {
        let settings = &self.campaign.meta().settings;
        if !settings.expanded_maps || settings.runs_ioi_702() {
            return;
        }
        let mut mods = settings.mods.clone();
        mods.push(ioi_702());
        let hosting = self.campaign.meta().hosting;
        let (actor, command) = match self.campaign.meta().host {
            Some(host) if hosting.mods_editable => (Actor::Player(host), Command::SetMods { mods }),
            _ => (Actor::System, Command::SetServerMods { mods }),
        };
        let mut cx = Cx { now: self.now, rng: &mut self.rng, content: &self.content };
        let _ = self.campaign.handle(actor, command, &mut cx);
        let total = u32::try_from(self.campaign.meta().settings.mods.len()).unwrap_or(u32::MAX);
        let ids: Vec<PlayerId> = self
            .campaign
            .roster()
            .iter()
            .filter(|(_, seat)| seat.mod_sync.is_none())
            .map(|(id, _)| id)
            .collect();
        for id in ids {
            let report = gc_domain::ModSync { status: gc_domain::SyncStatus::Synced, synced: total, total };
            let _ = self.campaign.handle(Actor::Player(id), Command::ReportModSync(report), &mut cx);
        }
    }

    /// Sends a command as seat `id`.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn player(&mut self, id: u32, command: Command) -> Result<Vec<Event>, Reject> {
        self.send(Actor::Player(PlayerId::new(id)), command)
    }

    /// Sends a command as the server.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn system(&mut self, command: Command) -> Result<Vec<Event>, Reject> {
        self.send(Actor::System, command)
    }

    /// Sends a command as seat `id` and panics when it is rejected.
    pub fn ok(&mut self, id: u32, command: Command) -> Vec<Event> {
        let shown = format!("{command:?}");
        self.player(id, command).unwrap_or_else(|reject| panic!("arrange step rejected: {id} {shown}: {reject}"))
    }

    /// Joins seat `id` the way gc-server does: `Join`, then `Presence{false}` until its socket opens.
    ///
    /// # Errors
    /// Returns the rejection of the join.
    pub fn join_offline(&mut self, id: u32) -> Result<(), Reject> {
        self.player(id, Command::Join { name: format!("P{id}") })?;
        self.presence(id, false);
        Ok(())
    }

    /// The server reports seat `id` connecting or disconnecting; panics when it is refused.
    pub fn presence(&mut self, id: u32, connected: bool) {
        self.system(Command::Presence { player: PlayerId::new(id), connected })
            .unwrap_or_else(|reject| panic!("arrange step rejected: presence {id} {connected}: {reject}"));
    }

    /// Connected seats playing on `side`.
    #[must_use]
    pub fn active(&self, side: Side) -> Vec<u32> {
        self.campaign.roster().active(side).into_iter().map(PlayerId::get).collect()
    }

    /// The side of seat `id`, if it has joined and has one.
    #[must_use]
    pub fn side_of(&self, id: u32) -> Option<Side> {
        self.campaign.roster().get(PlayerId::new(id)).and_then(|player| player.side)
    }

    /// The bound host seat.
    #[must_use]
    pub fn host(&self) -> PlayerId {
        self.campaign.meta().host.expect("a host is bound")
    }

    /// The current time.
    #[must_use]
    pub fn now(&self) -> Millis {
        self.now
    }

    /// Moves the clock forward.
    pub fn advance(&mut self, millis: u64) {
        self.now = self.now.plus_millis(millis);
    }

    /// The commander of a side.
    #[must_use]
    pub fn commander(&self, side: Side) -> Option<PlayerId> {
        self.campaign.office(side).commander()
    }

    /// The commander of a side, as a seat number.
    #[must_use]
    pub fn commander_seat(&self, side: Side) -> u32 {
        self.commander(side).expect("side has a commander").get()
    }

    /// The only ship of a side.
    #[must_use]
    pub fn only_ship(&self, side: Side) -> ShipId {
        let ships = self.campaign.board().fleet(side).ships();
        assert_eq!(ships.len(), 1, "side {side} has {} ships", ships.len());
        ships[0].id
    }

    /// Planets holding the side's ships.
    #[must_use]
    pub fn ship_planets(&self, side: Side) -> Vec<Option<String>> {
        self.campaign.board().fleet(side).ships().iter().map(|ship| ship.planet.as_ref().map(|id| id.as_str().to_owned())).collect()
    }

    /// Owner of a planet.
    #[must_use]
    pub fn owner(&self, planet: &str) -> Option<Side> {
        self.campaign.board().owner(planet)
    }

    /// Treasury credits.
    #[must_use]
    pub fn credits(&self, side: Side) -> u64 {
        self.campaign.economy(side).credits().get()
    }

    /// The side's commander orders its only ship to `to`.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn order(&mut self, side: Side, to: &str) -> Result<Vec<Event>, Reject> {
        let ship = self.only_ship(side);
        let commander = self.commander_seat(side);
        self.player(commander, Command::SetOrder { ship, to: PlanetId::new(to) })
    }

    /// The side's commander ends its turn.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn confirm(&mut self, side: Side) -> Result<Vec<Event>, Reject> {
        let commander = self.commander_seat(side);
        self.player(commander, Command::ConfirmTurn)
    }

    /// Both commanders end their turn, `a` first; collects the events.
    pub fn confirm_both(&mut self) -> Vec<Event> {
        let mut events = self.confirm(Side::A).unwrap();
        if matches!(self.campaign.turn().phase, Phase::Planning { .. }) {
            events.extend(self.confirm(Side::B).unwrap());
        }
        events
    }

    /// The host reports the current battle's winner.
    ///
    /// # Errors
    /// Returns the rejection.
    pub fn report(&mut self, winner: Side) -> Result<Vec<Event>, Reject> {
        let host = self.host().get();
        self.player(host, Command::ReportBattle { winner, report: Report::default() })
    }

    /// A slug from text.
    #[must_use]
    pub fn slug(text: &str) -> Slug {
        Slug::parse(text).unwrap()
    }

    /// The phase name.
    #[must_use]
    pub fn phase(&self) -> gc_domain::PhaseName {
        self.campaign.turn().phase.name()
    }
}

/// The IOI 7.02 mod row expanded maps need to start.
#[must_use]
pub fn ioi_702() -> gc_domain::ModEntry {
    gc_domain::ModEntry {
        name: "IOI - Instant Online Improvements V7.02".to_owned(),
        version: "7.02".to_owned(),
        nexus_mod_id: Some(3658),
        nexus_file_id: Some(34662),
        file_size: None,
        picture_url: None,
    }
}