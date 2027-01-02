//! One task per campaign owns its state; every change goes through its inbox, in order.
//!
//! The actor applies commands, saves, sends each socket its filtered events and view, plays the AI,
//! tracks link health, drives the battle reconciler, and carries chat between the campaign and the
//! battle plugin. Nothing else touches the campaign.

mod fanout;
mod links;
mod throttle;
mod unclaimed;

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use gc_battle::link::{self, Message, RosterUpdate, Show};
use gc_battle::{Armed, Outcome, PluginEvent, RosterRow};
use gc_content::{Content, PerSide, Side};
use gc_domain::{Actor, Campaign, Command, Cx, Event, HostStatus, Millis, Phase, Play, PlayerId, Reject, Role};
use gc_protocol::{
    BattleTicket, ChatChannel, ChatLine, ChatRefusal, ClientVersion, CloseReason, HostingMode, Info, InfoFaction, InfoGalaxy, JoinResponse,
    PROTOCOL_VERSION, SaveAction, SaveList, ServerMsg,
};
use rand::SeedableRng as _;
use rand_chacha::ChaCha20Rng;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;
use tracing::{Instrument as _, debug, info, warn};

use crate::battle::{BattleHost, Battles, Launched, PluginPorts, Reporting};
use crate::chat::{Chat, Origin, Said};
use crate::clock::Clock;
use crate::config::Tuning;
use crate::inbox::{ConnId, Connection, Denied, Request};
use crate::ingest::Ingest;
use crate::link::LinkHandle;
use crate::saves::SaveSlots;
use crate::seats::Seats;
use crate::store::{SCHEMA_VERSION, Save, Saver};
use crate::version::Mismatch;
use fanout::{Change, Fanout};
use links::Links;
use throttle::{CHAT, COMMANDS, Throttle};
use unclaimed::Unclaimed;

/// Requests waiting in a campaign's inbox before senders wait.
const INBOX: usize = 256;
/// Shortest gap between two timer ticks, so a deadline that does not move cannot spin.
const TICK_FLOOR: Duration = Duration::from_millis(250);
/// Most seats one campaign hands out.
const MAX_SEATS: usize = 4096;
/// Most sockets one seat may hold open; a further one replaces the oldest. Two lets a reconnect
/// overlap a socket the client has not seen close yet. Each socket is sent every change, so more
/// would let one seat multiply the server's work.
const MAX_SOCKETS_PER_SEAT: usize = 2;
/// How long the process waits after a local host leaves before it stops, so the `host/leave` reply
/// and the `ended` close frames reach the client first. Zero can cut them off.
const HOST_LEAVE_DELAY: Duration = Duration::from_millis(250);

/// How this process hosts battles; every campaign actor gets the same.
#[derive(Debug)]
pub struct BattleSetup {
    /// Who runs battle servers.
    pub host: BattleHost,
    /// Plugin event routing.
    pub ingest: Arc<Ingest>,
    /// The loopback ports the plugin reaches the master on.
    pub ports: PluginPorts,
    /// Kyber's player cap.
    pub kyber_max_players: u32,
}

/// Process facts every campaign actor reports or acts on.
#[derive(Debug)]
pub struct Process {
    /// Where battle servers run, for `/info`.
    pub hosting_mode: HostingMode,
    /// True when joining needs a password.
    pub join_password_required: bool,
    /// Set to true to stop the whole process (a local host left).
    pub shutdown: watch::Sender<bool>,
    /// The clock, intervals, and queue sizes campaigns run with.
    pub tuning: Tuning,
}

/// Process-wide facts every campaign actor shares.
#[derive(Debug)]
pub struct Shared {
    content: Arc<Content>,
    battles: BattleSetup,
    process: Process,
}

impl Shared {
    /// Bundles the content, battle hosting, and process facts.
    #[must_use]
    pub fn new(content: Arc<Content>, battles: BattleSetup, process: Process) -> Self {
        Self { content, battles, process }
    }
}

/// A cheap, cloneable address of one campaign actor. The actor stops when every handle is gone.
#[derive(Debug, Clone)]
pub struct Handle {
    id: Arc<str>,
    inbox: mpsc::Sender<Request>,
}

impl Handle {
    /// A handle with no actor behind it, and the requests sent to it, for unit tests.
    #[cfg(test)]
    pub(crate) fn detached(id: &str) -> (Self, mpsc::Receiver<Request>) {
        let (inbox, requests) = mpsc::channel(INBOX);
        (Self { id: Arc::from(id), inbox }, requests)
    }

    /// The campaign id.
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Sends a request and waits for its reply.
    async fn ask<T>(&self, make: impl FnOnce(oneshot::Sender<T>) -> Request) -> Option<T> {
        let (reply, answer) = oneshot::channel();
        self.inbox.send(make(reply)).await.ok()?;
        answer.await.ok()
    }

    /// Issues a seat and joins it.
    ///
    /// # Errors
    /// Returns [`Denied`] when the rules refuse the join or the campaign has stopped.
    pub async fn join(&self, name: String) -> Result<JoinResponse, Denied> {
        self.ask(|reply| Request::Join { name, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// Tells the chat that `name` was refused a join for their app's version.
    pub async fn refused_join(&self, name: String, mismatch: Mismatch, client: ClientVersion) {
        let _ = self.inbox.send(Request::RefusedJoin { name, mismatch, client }).await;
    }

    /// Tells the chat that a returning seat was refused for its app's version; false for wrong credentials.
    pub async fn refused_seat(&self, player: PlayerId, token: String, mismatch: Mismatch, client: ClientVersion) -> bool {
        self.ask(|reply| Request::RefusedSeat { player, token, mismatch, client, reply }).await.unwrap_or(false)
    }

    /// Opens a socket for a seat.
    ///
    /// # Errors
    /// Returns [`Denied::Unauthorized`] for wrong credentials or a seat that is not in the campaign.
    pub async fn connect(&self, player: PlayerId, token: String) -> Result<Connection, Denied> {
        self.ask(|reply| Request::Connect { player, token, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// Reports a closed socket.
    pub async fn disconnect(&self, conn: ConnId) {
        let _ = self.inbox.send(Request::Disconnect { conn }).await;
    }

    /// Forwards a socket's command; false when the campaign has stopped.
    pub async fn command(&self, conn: ConnId, id: u64, command: Command) -> bool {
        self.inbox.send(Request::Command { conn, id, command }).await.is_ok()
    }

    /// Forwards a socket's command that did not parse; false when the campaign has stopped.
    pub async fn unreadable(&self, conn: ConnId, id: u64, reason: String) -> bool {
        self.inbox.send(Request::Unreadable { conn, id, reason }).await.is_ok()
    }

    /// Forwards a socket's chat line; false when the campaign has stopped.
    pub async fn chat(&self, conn: ConnId, channel: ChatChannel, text: String) -> bool {
        self.inbox.send(Request::Chat { conn, channel, text }).await.is_ok()
    }

    /// Reports a heartbeat without waiting; when the inbox is full it is delivered once there is room, so a busy
    /// campaign never mistakes a live seat for one losing its connection.
    pub fn heartbeat(&self, player: PlayerId, rtt_ms: Option<u32>) {
        if let Err(mpsc::error::TrySendError::Full(request)) = self.inbox.try_send(Request::Heartbeat { player, rtt_ms }) {
            let inbox = self.inbox.clone();
            tokio::spawn(async move {
                let _ = inbox.send(request).await;
            });
        }
    }

    /// Checks seat credentials.
    pub async fn verify_seat(&self, player: PlayerId, token: String) -> bool {
        self.ask(|reply| Request::VerifySeat { player, token, reply }).await.unwrap_or(false)
    }

    /// Binds the host seat after a login.
    ///
    /// # Errors
    /// Returns [`Denied`] for wrong credentials or a seat that has not joined.
    pub async fn bind_host(&self, player: PlayerId, token: String) -> Result<(), Denied> {
        self.ask(|reply| Request::BindHost { player, token, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// The running battle's join ticket.
    ///
    /// # Errors
    /// Returns [`Denied`] for wrong credentials, a side not in the battle, or no running server.
    pub async fn ticket(&self, player: PlayerId, token: String) -> Result<BattleTicket, Denied> {
        self.ask(|reply| Request::Ticket { player, token, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// Reads or changes the campaign's saves for its host; returns them as they are afterwards.
    ///
    /// # Errors
    /// Returns [`Denied`] for wrong credentials, a seat that is not the host, or a save that cannot be used.
    pub async fn saves(&self, player: PlayerId, token: String, action: SaveAction) -> Result<SaveList, Denied> {
        self.ask(|reply| Request::Saves { player, token, action, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// Ends a locally hosted campaign because its host left.
    ///
    /// # Errors
    /// Returns [`Denied`] for wrong credentials, a seat that is not the host, or dedicated hosting.
    pub async fn host_leave(&self, player: PlayerId, token: String) -> Result<(), Denied> {
        self.ask(|reply| Request::HostLeave { player, token, reply }).await.unwrap_or(Err(Denied::Unavailable))
    }

    /// Public campaign facts.
    pub async fn info(&self) -> Option<Info> {
        self.ask(|reply| Request::Info { reply }).await
    }

    /// Asks the actor to save and stop.
    pub async fn stop(&self) {
        let _ = self.inbox.send(Request::Stop).await;
    }
}

/// How long a name is not reported refused again.
const REFUSAL_QUIET: Duration = Duration::from_secs(60);

/// What a campaign loads from its folder: the save, its writer, and the chat.
#[derive(Debug)]
pub struct Stored {
    /// The rules state and seats.
    pub save: Save,
    /// Writes later saves.
    pub saver: Saver,
    /// The chat log.
    pub chat: Chat,
    /// The campaign's saves.
    pub slots: SaveSlots,
}

/// Starts the actor for a loaded or new campaign.
#[must_use]
pub fn spawn(id: String, stored: Stored, shared: Arc<Shared>) -> (Handle, tokio::task::JoinHandle<()>) {
    let Stored { save, saver, chat, slots } = stored;
    let (inbox_tx, inbox) = mpsc::channel(INBOX);
    let (launched_tx, launched) = mpsc::unbounded_channel();
    let setup = &shared.battles;
    let reporting = Reporting::new(Arc::clone(&setup.ingest), setup.ports, inbox_tx.downgrade(), launched_tx);
    let battles = Battles::new(setup.host.clone(), reporting, setup.kyber_max_players);
    let handle = Handle { id: Arc::from(id.as_str()), inbox: inbox_tx };
    let tuning = shared.process.tuning;
    let campaign_actor = CampaignActor {
        id,
        shared,
        campaign: save.campaign,
        seats: save.seats,
        version: save.version,
        saver: Some(saver),
        slots,
        rng: ChaCha20Rng::from_os_rng(),
        fanout: Fanout::new(tuning.outbox_frames),
        links: Links::default(),
        throttle: Throttle::new(COMMANDS),
        chat,
        chat_rate: Throttle::new(CHAT),
        refusals: HashMap::new(),
        battles,
        battle_link: None,
        followups: VecDeque::new(),
        ai_turn: PerSide::default(),
        next_sweep: tuning.clock.instant(),
        tick_floor: tuning.clock.instant(),
        removed: Vec::new(),
        unclaimed: Unclaimed::new(tuning.claim_window),
        side_since: std::collections::HashMap::new(),
    };
    let mut campaign_actor = campaign_actor;
    campaign_actor.side_since = campaign_actor.campaign.roster().iter().map(|(player, seat)| (player, (seat.side, Millis::new(0)))).collect();
    let span = tracing::info_span!("campaign", id = %handle.id);
    let task = tokio::spawn(campaign_actor.run(inbox, launched).instrument(span));
    (handle, task)
}

/// The state one campaign task owns.
struct CampaignActor {
    id: String,
    shared: Arc<Shared>,
    campaign: Campaign,
    seats: Seats,
    version: u64,
    saver: Option<Saver>,
    slots: SaveSlots,
    rng: ChaCha20Rng,
    fanout: Fanout,
    links: Links,
    throttle: Throttle,
    chat: Chat,
    chat_rate: Throttle,
    /// When each name was last reported refused.
    refusals: HashMap<String, Instant>,
    battles: Battles,
    battle_link: Option<BattleLink>,
    followups: VecDeque<(Actor, Command)>,
    ai_turn: PerSide<Option<u32>>,
    next_sweep: Instant,
    tick_floor: Instant,
    removed: Vec<PlayerId>,
    /// Seats from a join that have not opened a socket yet.
    unclaimed: Unclaimed,
    /// When each seat joined its current side; seats from the save count from the start.
    side_since: std::collections::HashMap<PlayerId, (Option<Side>, Millis)>,
}

impl CampaignActor {
    /// The clock this campaign reads time from.
    fn clock(&self) -> Clock {
        self.shared.process.tuning.clock
    }

    /// Wall time now.
    fn now(&self) -> Millis {
        self.clock().now()
    }

    /// Monotonic time now, for timers.
    fn instant(&self) -> Instant {
        self.clock().instant()
    }

    /// The monotonic instant of a wall-clock deadline.
    fn instant_of(&self, at: Millis) -> Instant {
        self.instant() + Duration::from_millis(at.get().saturating_sub(self.now().get()))
    }

    /// Serves requests, launch results, and timers until stopped or every handle is gone.
    async fn run(mut self, mut inbox: mpsc::Receiver<Request>, mut launched: mpsc::UnboundedReceiver<Launched>) {
        self.boot();
        loop {
            let wake = self.wake();
            tokio::select! {
                request = inbox.recv() => match request {
                    Some(Request::Stop) | None => break,
                    Some(request) => self.on_request(request),
                },
                Some(result) = launched.recv() => self.on_launched(result),
                () = sleep_until(wake) => self.on_timer(),
            }
        }
        self.shut_down().await;
    }

    /// Clears what a restart made stale: saved presence, and a saved battle server status, which
    /// describes a server this process never started. Then reconciles and lets the AI play.
    fn boot(&mut self) {
        let saved_connected: Vec<PlayerId> =
            self.campaign.roster().iter().filter(|(_, seat)| seat.connected).map(|(player, _)| player).collect();
        for player in saved_connected {
            self.followups.push_back((Actor::System, Command::Presence { player, connected: false }));
        }
        let now = self.now();
        let instant = self.instant();
        let seats: Vec<(PlayerId, bool, gc_domain::Health)> =
            self.campaign.roster().iter().map(|(player, seat)| (player, seat.claimed, seat.health)).collect();
        for (player, claimed, health) in seats {
            if !claimed {
                self.unclaimed.issued(player, instant);
            }
            let restarted = gc_domain::Health { losing_since: health.losing_since.or(Some(now)), ..health };
            self.followups.push_back((Actor::System, Command::Health { player, health: restarted }));
        }
        if let Some(command) = self.boot_command()
            && let Err(reason) = self.apply(Actor::System, command)
        {
            warn!(reason = %reason, "campaign.boot.battle_reset.refused");
        }
        self.battles.reconcile(&self.campaign, 0);
        self.play_ai();
        self.drain();
    }

    /// What a boot changes in the saved state. A local host's process starts only when the host loads the save, so the
    /// campaign waits for them to continue; a dedicated restart relaunches a saved battle at once.
    fn boot_command(&self) -> Option<Command> {
        if self.shared.process.hosting_mode == HostingMode::Local {
            return Some(Command::Reload);
        }
        matches!(self.campaign.turn().phase, Phase::Battle { .. }).then_some(Command::SetBattleHost(HostStatus::Starting))
    }

    /// Tears down the battle, closes every socket, and writes the last save and chat lines.
    async fn shut_down(mut self) {
        self.battles.teardown();
        self.fanout.close_all(CloseReason::Shutdown);
        if let Some(saver) = self.saver.take() {
            saver.finish().await;
        }
        self.chat.finish().await;
    }

    /// The earliest of the campaign deadline, a due battle launch, the next health sweep, and an unclaimed seat's expiry.
    fn wake(&self) -> Option<Instant> {
        let deadline = self.campaign.next_deadline().map(|at| self.instant_of(at).max(self.tick_floor));
        let sweep = self.links.watching().then_some(self.next_sweep);
        [deadline, self.battles.wake(), sweep, self.unclaimed.next_due()].into_iter().flatten().min()
    }

    /// Runs every timer that is due.
    fn on_timer(&mut self) {
        let now = self.instant();
        if is_due(self.campaign.next_deadline(), self.now()) && self.tick_floor <= now {
            self.tick_floor = now + TICK_FLOOR;
            self.followups.push_back((Actor::System, Command::Tick));
        }
        if let Some(command) = self.battles.launch(&self.campaign, &self.shared.content) {
            self.followups.push_back((Actor::System, command));
        }
        if self.links.watching() && self.next_sweep <= now {
            self.next_sweep = now + self.shared.process.tuning.health_every;
            let wall = self.now();
            let swept: Vec<(Actor, Command)> =
                self.links.sweep(&self.campaign, wall).into_iter().map(|(player, health)| (Actor::System, Command::Health { player, health })).collect();
            if !swept.is_empty() {
                for result in self.apply_all(swept) {
                    if let Err(reason) = result {
                        debug!(reason = %reason, "campaign.health.refused");
                    }
                }
            }
        }
        // A join whose client never connected (it failed, timed out, or quit) leaves no seat behind.
        for player in self.unclaimed.take_expired(now) {
            info!(player = %player, "campaign.seat.unclaimed_withdrawn");
            self.followups.push_back((Actor::Player(player), Command::Leave));
        }
        self.drain();
    }

    /// Records a finished battle launch.
    fn on_launched(&mut self, launched: Launched) {
        if let Some(command) = self.battles.launched(launched) {
            self.followups.push_back((Actor::System, command));
        }
        self.drain();
    }

    /// Handles one inbox request.
    fn on_request(&mut self, request: Request) {
        match request {
            Request::Join { name, reply } => answer(reply, self.join(name)),
            Request::Connect { player, token, reply } => self.connect(player, &token, reply),
            Request::Disconnect { conn } => self.disconnect(conn),
            Request::Command { conn, id, command } => self.socket_command(conn, id, command),
            Request::Chat { conn, channel, text } => self.socket_chat(conn, channel, text),
            Request::Unreadable { conn, id, reason } => self.refuse_unreadable(conn, id, reason),
            Request::Heartbeat { player, rtt_ms } => {
                let now = self.now();
                self.links.heartbeat(player, rtt_ms, now);
            }
            Request::VerifySeat { player, token, reply } => answer(reply, self.seats.verify(player, &token)),
            Request::RefusedJoin { name, mismatch, client } => self.post_refusal(&name, mismatch, &client),
            Request::RefusedSeat { player, token, mismatch, client, reply } => {
                answer(reply, self.refused_seat(player, &token, mismatch, &client));
            }
            Request::BindHost { player, token, reply } => answer(reply, self.bind_host(player, &token)),
            Request::Ticket { player, token, reply } => answer(reply, self.ticket(player, &token)),
            Request::HostLeave { player, token, reply } => answer(reply, self.host_leave(player, &token)),
            Request::Info { reply } => answer(reply, self.info()),
            Request::Saves { player, token, action, reply } => answer(reply, self.saves(player, &token, action)),
            Request::PluginEvent { event } => self.plugin_event(&event),
            Request::LinkOpened { match_key, link } => self.link_opened(match_key, link),
            Request::BattleChat { match_key, said } => self.battle_chat(&match_key, said),
            Request::Stop => {}
        }
        self.drain();
    }

    /// Applies one command and its follow-ups; the first command's rejection is returned.
    fn step(&mut self, actor: Actor, command: Command) -> Result<(), Denied> {
        let result = self.apply(actor, command).map_err(Denied::Rejected);
        self.drain();
        result
    }

    /// Applies queued follow-ups and AI turns until none remain.
    fn drain(&mut self) {
        loop {
            while let Some((actor, command)) = self.followups.pop_front() {
                if let Err(reason) = self.apply(actor, command) {
                    debug!(reason = %reason, "campaign.followup.refused");
                }
            }
            if !self.play_ai() {
                break;
            }
        }
        self.close_removed();
        self.prune_link();
        self.sync_battle_roster();
    }

    /// Applies one command and publishes the change.
    fn apply(&mut self, actor: Actor, command: Command) -> Result<(), Reject> {
        self.apply_all(vec![(actor, command)]).pop().unwrap_or(Ok(()))
    }

    /// Applies several commands and publishes them as one change, so a batch (one health sweep) sends each socket
    /// one snapshot and queues one save. A batch that changes nothing publishes nothing. Returns each command's result.
    fn apply_all(&mut self, commands: Vec<(Actor, Command)>) -> Vec<Result<(), Reject>> {
        let now = self.now();
        let before = self.campaign.clone();
        let hidden = PerSide::from_fn(|side| self.campaign.hidden_purchases(side));
        let mut events = Vec::new();
        let mut results = Vec::with_capacity(commands.len());
        for (actor, command) in commands {
            let mut cx = Cx { now, rng: &mut self.rng, content: &self.shared.content };
            results.push(self.campaign.handle(actor, command, &mut cx).map(|step| events.extend(step)));
        }
        if events.is_empty() && self.campaign == before {
            return results;
        }
        let revealed = hidden.map(|side, before| before.saturating_sub(self.campaign.hidden_purchases(side)));
        self.commit(&Change { version: self.version + 1, events: &events, revealed, now });
        results
    }

    /// Revokes the seats of players who left, saves, sends every socket its share, and reconciles the battle.
    fn commit(&mut self, change: &Change<'_>) {
        self.version = change.version;
        for event in change.events {
            if let Event::PlayerLeft { player } = event {
                self.seats.revoke(*player);
                self.unclaimed.forget(*player);
                self.removed.push(*player);
            }
        }
        self.save();
        self.note_side_changes();
        let dropped = self.fanout.broadcast(&self.campaign, change);
        self.battles.reconcile(&self.campaign, change.longest_playback());
        for player in dropped {
            self.socket_gone(player);
        }
    }

    /// Closes the sockets of seats that left or were removed; runs after replies so a `leave` is acked first.
    fn close_removed(&mut self) {
        for player in std::mem::take(&mut self.removed) {
            self.throttle.forget(player);
            self.chat_rate.forget(player);
            for _ in self.fanout.close_seat(player, CloseReason::Removed) {
                self.socket_gone(player);
            }
        }
    }

    /// Records when each seat joined its current side, for the team chat it may replay.
    fn note_side_changes(&mut self) {
        let now = self.now();
        let roster = self.campaign.roster();
        self.side_since.retain(|player, _| roster.contains(*player));
        for (player, seat) in roster.iter() {
            let entry = self.side_since.entry(player).or_insert((seat.side, now));
            if entry.0 != seat.side {
                *entry = (seat.side, now);
            }
        }
    }

    /// Queues the save of the current state.
    fn save(&self) {
        let Some(saver) = &self.saver else { return };
        let save = Save {
            schema_version: SCHEMA_VERSION,
            version: self.version,
            campaign: self.campaign.clone(),
            seats: self.seats.clone(),
        };
        if let Err(err) = saver.save(&save) {
            warn!(error = %format_args!("{err:#}"), "campaign.save.encode.failed");
        }
    }

    /// Queues the AI's turn for every AI side that has not planned this turn; true when it queued any. It waits while
    /// the campaign does, since the rules would refuse the moves and the turn's one try would be spent.
    fn play_ai(&mut self) -> bool {
        if !matches!(self.campaign.turn().phase, Phase::Planning { .. }) || !self.campaign.waiting_for().is_empty() {
            return false;
        }
        let turn = self.campaign.turn().number;
        let mut queued = false;
        for side in self.campaign.ai_sides() {
            if self.campaign.orders(side).done() || self.ai_turn[side] == Some(turn) {
                continue;
            }
            self.ai_turn[side] = Some(turn);
            let now = self.now();
            let mut cx = Cx { now, rng: &mut self.rng, content: &self.shared.content };
            for command in gc_ai::plan_turn(&self.campaign, side, &mut cx) {
                self.followups.push_back((Actor::Ai(side), command));
                queued = true;
            }
        }
        queued
    }

    /// Issues a seat and joins it; the seat is withdrawn when the rules refuse.
    fn join(&mut self, name: String) -> Result<JoinResponse, Denied> {
        if self.campaign.play().is_solo() && self.campaign.roster().playing_count() >= 1 {
            return Err(Denied::Singleplayer);
        }
        if self.seats.len() >= MAX_SEATS {
            return Err(Denied::Rejected(Reject::Full));
        }
        let (player, credentials) = self.seats.issue();
        if let Err(denied) = self.step(Actor::Player(player), Command::Join { name }) {
            self.seats.revoke(player);
            self.save();
            return Err(denied);
        }
        self.step(Actor::System, Command::Presence { player, connected: false })?;
        let issued = self.instant();
        self.unclaimed.issued(player, issued);
        info!(player = %player, "campaign.seat.joined");
        Ok(JoinResponse { match_id: self.id.clone(), player_id: player, credentials })
    }

    /// Binds a logged-in host to its seat after checking the seat's credentials.
    fn bind_host(&mut self, player: PlayerId, token: &str) -> Result<(), Denied> {
        self.authorized(player, token)?;
        self.step(Actor::System, Command::BindHost { player })
    }

    /// Opens a socket for a seated player after checking its credentials, then sends its first view.
    fn connect(&mut self, player: PlayerId, token: &str, reply: oneshot::Sender<Result<Connection, Denied>>) {
        if !self.seats.verify(player, token) || !self.campaign.roster().contains(player) {
            let _ = reply.send(Err(Denied::Unauthorized));
            return;
        }
        if self.fanout.replace_oldest(player, MAX_SOCKETS_PER_SEAT).is_some() {
            self.socket_gone(player);
        }
        let (id, frames) = self.fanout.open(player);
        if reply.send(Ok(Connection::new(id, player, frames))).is_err() {
            self.fanout.close(id);
            return;
        }
        self.unclaimed.forget(player);
        let _ = self.fanout.send(id, &ServerMsg::welcome(player));
        let now = self.now();
        let _ = self.fanout.send_snapshot(id, &self.campaign, self.version, now);
        let side = self.campaign.roster().get(player).and_then(|seat| seat.side);
        let since = self.side_since.get(&player).filter(|(known, _)| *known == side).map_or(now, |(_, at)| *at);
        let _ = self.fanout.send_chat(id, self.chat.history(side, since));
        if self.links.opened(player, now) && self.campaign.roster().contains(player) {
            self.followups.push_back((Actor::System, Command::Presence { player, connected: true }));
        }
    }

    /// Forgets a closed socket.
    fn disconnect(&mut self, conn: ConnId) {
        if let Some(player) = self.fanout.close(conn) {
            self.socket_gone(player);
        }
    }

    /// Records that a seat's socket is gone; the last one marks the seat disconnected.
    fn socket_gone(&mut self, player: PlayerId) {
        if self.links.closed(player) && !self.fanout.has_seat(player) && self.campaign.roster().contains(player) {
            self.followups.push_back((Actor::System, Command::Presence { player, connected: false }));
        }
    }

    /// Applies a socket's command and answers on the same socket, after the broadcast. A seat over its
    /// command rate is refused without applying anything.
    fn socket_command(&mut self, conn: ConnId, id: u64, command: Command) {
        let Some(player) = self.fanout.player_of(conn) else {
            return;
        };
        let now = self.instant();
        if !self.throttle.try_spend(player, now) {
            debug!(player = %player, "campaign.command.rate_limited");
            self.reply_on(conn, &ServerMsg::Rejected { id, reason: Reject::RateLimited });
            return;
        }
        let leaving = matches!(command, Command::Leave);
        let reply = match self.apply(Actor::Player(player), command) {
            Ok(()) => ServerMsg::Ack { id },
            Err(reason) => ServerMsg::Rejected { id, reason },
        };
        let kept_seat = leaving && matches!(reply, ServerMsg::Ack { .. }) && self.campaign.roster().contains(player);
        self.reply_on(conn, &reply);
        if kept_seat {
            self.removed.push(player);
        }
    }

    /// Takes a socket's chat line within the seat's chat budget, or tells the socket why not.
    fn socket_chat(&mut self, conn: ConnId, channel: ChatChannel, text: String) {
        let Some(player) = self.fanout.player_of(conn) else {
            return;
        };
        let Some(seat) = self.campaign.roster().get(player) else {
            return;
        };
        let said = Said { player: Some(player), name: seat.name.clone(), side: seat.side, channel, text, origin: Origin::Map };
        let now = self.instant();
        if !self.chat_rate.try_spend(player, now) {
            self.reply_on(conn, &ServerMsg::ChatRefused { reason: ChatRefusal::RateLimited });
            return;
        }
        let at = self.now();
        match self.chat.post(&said, at) {
            Ok(line) => {
                self.publish_chat(&line);
                self.relay_to_battle(&line);
            }
            Err(reason) => self.reply_on(conn, &ServerMsg::ChatRefused { reason }),
        }
    }

    /// A returning seat on the wrong version: named in chat, never connected.
    fn refused_seat(&mut self, player: PlayerId, token: &str, mismatch: Mismatch, client: &ClientVersion) -> bool {
        if !self.seats.verify(player, token) {
            return false;
        }
        if let Some(name) = self.campaign.roster().get(player).map(|seat| seat.name.clone()) {
            self.post_refusal(&name, mismatch, client);
        }
        true
    }

    /// Posts a refused join to everyone's chat, once per name per [`REFUSAL_QUIET`] so retries do not flood it.
    fn post_refusal(&mut self, name: &str, mismatch: Mismatch, client: &ClientVersion) {
        let now = self.instant();
        self.refusals.retain(|_, posted| now.saturating_duration_since(*posted) < REFUSAL_QUIET);
        if self.refusals.contains_key(name) || name.trim().is_empty() {
            return;
        }
        self.refusals.insert(name.to_owned(), now);
        let text = mismatch.notice(client);
        let notice = Said { player: None, name: name.to_owned(), side: None, channel: ChatChannel::All, text, origin: Origin::Map };
        let at = self.now();
        if let Ok(line) = self.chat.post(&notice, at) {
            self.publish_chat(&line);
            self.relay_to_battle(&line);
        }
    }

    /// Keeps a plugin link for the armed match and sends it the recent campaign lines to replay.
    fn link_opened(&mut self, match_key: String, handle: LinkHandle) {
        let Some(armed) = self.battles.armed().filter(|armed| armed.match_key == match_key) else {
            debug!("battle.link.stale");
            return;
        };
        let replay: Vec<Message> = self
            .chat
            .battle_replay()
            .iter()
            .filter_map(|line| show(line, armed))
            .map(|show| Message::Show(Show { replay: true, ..show }))
            .collect();
        if replay.iter().all(|message| handle.send(message)) {
            info!("battle.link.opened");
            self.battle_link = Some(BattleLink { match_key, handle, roster: None });
        }
    }

    /// Sends the plugin the current seats when they differ from what it last got, so a player who joins
    /// or changes side mid-battle is seated on their side's team; a link that is closed or stuck is dropped.
    fn sync_battle_roster(&mut self) {
        let Some(open) = &mut self.battle_link else { return };
        let rows = gc_battle::roster_rows(&self.campaign);
        if open.roster.as_ref() == Some(&rows) {
            return;
        }
        if open.handle.send(&Message::Roster(RosterUpdate { players: rows.clone() })) {
            open.roster = Some(rows);
        } else {
            warn!("battle.link.dropped");
            self.battle_link = None;
        }
    }

    /// Sends a campaign line into the battle; a link that is closed or stuck is dropped.
    fn relay_to_battle(&mut self, line: &ChatLine) {
        let Some(open) = &self.battle_link else { return };
        let Some(armed) = self.battles.armed().filter(|armed| armed.match_key == open.match_key) else { return };
        let Some(show) = show(line, armed) else { return };
        if !open.handle.send(&Message::Show(show)) {
            warn!("battle.link.dropped");
            self.battle_link = None;
        }
    }

    /// Takes a line a seated player said in the battle, within their chat budget. It reaches the
    /// campaign's sockets only; the battle already showed it.
    fn battle_chat(&mut self, match_key: &str, said: link::Said) {
        let Some(armed) = self.battles.armed().filter(|armed| armed.match_key == match_key) else { return };
        let Some(speaker) = link::speaker(&said, armed, self.campaign.roster()) else {
            debug!("battle.chat.unknown_speaker");
            return;
        };
        let now = self.instant();
        if !self.chat_rate.try_spend(speaker.player, now) {
            return;
        }
        let name = self.campaign.roster().get(speaker.player).map(|seat| seat.name.clone()).unwrap_or_default();
        let channel = match said.channel {
            link::Channel::All => ChatChannel::All,
            link::Channel::Team => ChatChannel::Team,
        };
        let heard = Said { player: Some(speaker.player), name, side: Some(speaker.side), channel, text: said.text, origin: Origin::Battle };
        let at = self.now();
        if let Ok(line) = self.chat.post(&heard, at) {
            self.publish_chat(&line);
        }
    }

    /// Drops the plugin link once its match is no longer the armed one.
    fn prune_link(&mut self) {
        let armed = self.battles.armed().map(|armed| armed.match_key.as_str());
        if self.battle_link.as_ref().is_some_and(|link| Some(link.match_key.as_str()) != armed) {
            self.battle_link = None;
        }
    }

    /// Sends a new chat line to every socket that may read it.
    fn publish_chat(&mut self, line: &ChatLine) {
        for player in self.fanout.broadcast_chat(&self.campaign, line) {
            self.socket_gone(player);
        }
    }

    /// Sends a reply on one socket; a stuck socket is dropped.
    fn reply_on(&mut self, conn: ConnId, reply: &ServerMsg) {
        if let Some(stuck) = self.fanout.send(conn, reply) {
            self.socket_gone(stuck);
        }
    }

    /// Checks seat credentials.
    fn authorized(&self, player: PlayerId, token: &str) -> Result<(), Denied> {
        if self.seats.verify(player, token) { Ok(()) } else { Err(Denied::Unauthorized) }
    }

    /// Refuses on the socket a command whose body did not parse.
    fn refuse_unreadable(&mut self, conn: ConnId, id: u64, reason: String) {
        self.reply_on(conn, &ServerMsg::Rejected { id, reason: Reject::Unreadable(reason) });
    }

    /// The join ticket for a seat with valid credentials that plays a side in the running battle.
    fn ticket(&self, player: PlayerId, token: &str) -> Result<BattleTicket, Denied> {
        self.authorized(player, token)?;
        let Phase::Battle { fight, .. } = &self.campaign.turn().phase else {
            return Err(Denied::NoBattle);
        };
        let seat = self.campaign.roster().get(player).ok_or(Denied::Rejected(Reject::UnknownPlayer))?;
        let side = seat.side.filter(|_| seat.role == Role::Player).ok_or(Denied::NotParticipant)?;
        if !fight.involves(side) {
            return Err(Denied::NotParticipant);
        }
        self.battles.ticket().cloned().ok_or(Denied::NoBattle)
    }

    /// Does what the host asks with the campaign's saves, then lists them.
    fn saves(&mut self, player: PlayerId, token: &str, action: SaveAction) -> Result<SaveList, Denied> {
        self.authorized(player, token)?;
        if self.campaign.meta().host != Some(player) {
            return Err(Denied::NotHost);
        }
        match action {
            SaveAction::List => {}
            SaveAction::Create { name } => self.slots.create(&name, self.started()?, self.now())?,
            SaveAction::Overwrite { save_id, name } => self.slots.overwrite(&save_id, &name, self.started()?, self.now())?,
            SaveAction::Rename { save_id, name } => self.slots.rename(&save_id, &name)?,
            SaveAction::Delete { save_id } => self.slots.delete(&save_id)?,
            SaveAction::Load { save_id } => self.load_save(&save_id)?,
        }
        Ok(SaveList { saves: self.slots.list() })
    }

    /// The campaign, once it is past its lobby and so holds a game worth saving.
    fn started(&self) -> Result<&Campaign, Denied> {
        if self.campaign.turn().phase == Phase::Lobby { Err(Denied::NotStarted) } else { Ok(&self.campaign) }
    }

    /// Takes the running campaign back to a save: the battle it had is stopped, the AI forgets the turns it played,
    /// and every socket is told and sent the loaded view.
    fn load_save(&mut self, save_id: &str) -> Result<(), Denied> {
        if !self.campaign.meta().hosting.play.is_solo() {
            return Err(Denied::LoadNeedsSingleplayer);
        }
        let saved = self.slots.read(save_id)?;
        let now = self.now();
        self.battles.teardown();
        self.battle_link = None;
        self.followups.clear();
        self.ai_turn = PerSide::default();
        let events = self.campaign.restore(saved.campaign, &saved.name, now);
        self.commit(&Change { version: self.version + 1, events: &events, revealed: PerSide::default(), now });
        Ok(())
    }

    /// Ends a locally hosted campaign when its host leaves, then stops the process. Whether the
    /// campaign is local comes from its save, not from how this process was started.
    fn host_leave(&mut self, player: PlayerId, token: &str) -> Result<(), Denied> {
        self.authorized(player, token)?;
        if self.campaign.meta().host != Some(player) {
            return Err(Denied::NotHost);
        }
        if !self.campaign.meta().hosting.mods_editable || self.shared.process.hosting_mode == HostingMode::Dedicated {
            return Err(Denied::NotLocal);
        }
        let name = self.campaign.host_name().map(str::to_owned);
        self.step(Actor::System, Command::EndByHost { name })?;
        self.fanout.close_all(CloseReason::Ended);
        info!("campaign.host_leave.shutdown");
        let shutdown = self.shared.process.shutdown.clone();
        tokio::spawn(async move {
            tokio::time::sleep(HOST_LEAVE_DELAY).await;
            shutdown.send_replace(true);
        });
        Ok(())
    }

    /// Turns a plugin match end into a battle report.
    fn plugin_event(&mut self, event: &PluginEvent) {
        let Some(armed) = self.battles.armed().filter(|armed| armed.match_key == event.match_key) else {
            debug!("battle.event.stale");
            return;
        };
        let outcome = gc_battle::interpret(event, armed, self.campaign.roster());
        if let Some(command) = outcome_command(outcome, event.tie == Some(true)) {
            self.followups.push_back((Actor::System, command));
        }
    }

    /// Public facts for `/info`.
    fn info(&self) -> Info {
        let snapshot = self.campaign.snapshot();
        let settings = &self.campaign.meta().settings;
        let faction =
            |side: Side| InfoFaction { id: snapshot.factions[side].id.clone(), name: snapshot.factions[side].name.clone() };
        // A co-op team fills one side, so only its seats are on offer.
        let seats = if self.campaign.play() == Play::Coop { settings.max_players / 2 } else { settings.max_players };
        Info {
            protocol: PROTOCOL_VERSION,
            name: settings.name.clone(),
            factions: PerSide::from_fn(faction),
            match_id: self.id.clone(),
            players: u32::try_from(self.campaign.roster().connected_playing_count()).unwrap_or(u32::MAX),
            max: seats,
            phase: self.campaign.turn().phase.name(),
            join_password_required: self.shared.process.join_password_required,
            hosting_mode: self.shared.process.hosting_mode,
            play: self.campaign.play(),
            mods_editable: self.campaign.meta().hosting.mods_editable,
            galaxy: InfoGalaxy {
                name: snapshot.galaxy.name().to_owned(),
                planet_count: u32::try_from(snapshot.galaxy.planets().len()).unwrap_or(u32::MAX),
            },
        }
    }
}

/// The open link to the battle plugin and the match it belongs to.
#[derive(Debug)]
struct BattleLink {
    match_key: String,
    handle: LinkHandle,
    /// The seats last sent to the plugin; `None` until the first roster update.
    roster: Option<Vec<RosterRow>>,
}

/// A campaign line to show in the battle now; `None` for a team line whose side is not in the battle.
fn show(line: &ChatLine, armed: &Armed) -> Option<Show> {
    let team = match line.channel {
        ChatChannel::All => None,
        ChatChannel::Team => Some(link::team_of(armed, line.side?)?),
    };
    Some(Show { team, lines: link::game_lines(&line.name, &line.text), replay: false })
}

/// Sends a reply; a requester that stopped waiting is ignored.
fn answer<T>(reply: oneshot::Sender<T>, value: T) {
    let _ = reply.send(value);
}

/// True when a wall-clock deadline has passed; compared in wall-clock millis, since a fresh `Instant` read never equals an older one.
fn is_due(deadline: Option<Millis>, wall: Millis) -> bool {
    deadline.is_some_and(|at| at <= wall)
}

/// Sleeps until `wake`, or forever when there is nothing to wake for.
async fn sleep_until(wake: Option<Instant>) {
    match wake {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// The campaign command a plugin outcome calls for: the result, or the battle offered again (draw, no winner,
/// abort); `tie` is the event's draw flag. Stats snapshots call for nothing.
fn outcome_command(outcome: Outcome, tie: bool) -> Option<Command> {
    let message = match outcome {
        Outcome::Result { winner, report } => {
            info!(winner = %winner.letter(), "battle.event.result");
            return Some(Command::ReportBattle { winner, report });
        }
        Outcome::NoWinner if tie => {
            warn!("battle.event.draw");
            "The battle was a draw. Start it again."
        }
        Outcome::NoWinner => {
            warn!("battle.event.no_winner");
            "The battle ended without a winner. Start it again."
        }
        Outcome::Aborted => {
            warn!("battle.event.aborted");
            "The battle ended without a result. Start it again."
        }
        Outcome::Stats => return None,
    };
    Some(Command::SetBattleHost(HostStatus::Failed { message: message.to_owned() }))
}

#[cfg(test)]
/// Which campaign command each plugin outcome turns into.
mod outcome_tests {
    use gc_domain::Report;

    use super::*;

    /// The failure message an outcome offers the battle again with, if it does.
    fn retry_message(outcome: Outcome, tie: bool) -> Option<String> {
        match outcome_command(outcome, tie) {
            Some(Command::SetBattleHost(HostStatus::Failed { message })) => Some(message),
            _ => None,
        }
    }

    /// A draw offers the battle again instead of leaving it unresolved.
    #[test]
    fn a_draw_offers_the_battle_again() {
        assert_eq!(retry_message(Outcome::NoWinner, true).as_deref(), Some("The battle was a draw. Start it again."));
    }

    /// A match end with no known winner and no draw flag is offered again too.
    #[test]
    fn no_winner_offers_the_battle_again() {
        assert_eq!(retry_message(Outcome::NoWinner, false).as_deref(), Some("The battle ended without a winner. Start it again."));
    }

    /// An aborted match keeps its own message.
    #[test]
    fn an_abort_offers_the_battle_again() {
        assert_eq!(retry_message(Outcome::Aborted, false).as_deref(), Some("The battle ended without a result. Start it again."));
    }

    /// A winner is reported, and a stats snapshot changes nothing.
    #[test]
    fn a_winner_is_reported_and_stats_do_nothing() {
        let report = Report::default();
        let reported = outcome_command(Outcome::Result { winner: Side::B, report: report.clone() }, false);
        assert_eq!(reported, Some(Command::ReportBattle { winner: Side::B, report }));
        assert_eq!(outcome_command(Outcome::Stats, false), None);
    }
}

#[cfg(test)]
/// Timer due checks.
mod timer_tests {
    use super::*;

    /// A deadline is due at its own millisecond and after, never before or when there is none.
    #[test]
    fn a_deadline_is_due_from_its_own_millisecond() {
        let at = Millis::new(1_000);
        assert!(is_due(Some(at), Millis::new(1_000)));
        assert!(is_due(Some(at), Millis::new(1_250)));
        assert!(!is_due(Some(at), Millis::new(999)));
        assert!(!is_due(None, Millis::new(1_000)));
    }
}
