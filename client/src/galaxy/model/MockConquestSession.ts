// DEV-only session for `?mock=1`: serves Rust-generated fixture views, acks every command without rules, and echoes chat.
import { Result } from "true-myth/result";
import { Task } from "true-myth/task";
import { CampaignCommands, CommandSink } from "../../net/CampaignCommands.js";
import { ConquestSessionPort, type SeatAuth } from "../../net/ConquestSessionPort.js";
import { ConquestSessionStore, type ConquestSnapshot } from "../../net/ConquestSessionStore.js";
import type { LocalConnectionHealth } from "../../net/LinkHealth.js";
import type { CommandTask } from "../../net/PendingCommands.js";
import { ChatHistory } from "../../net/ChatHistory.js";
import { ServerClock } from "../../net/ServerClock.js";
import type { ChatChannel, ChatLine } from "../../net/wire/chat.js";
import type { Command } from "../../net/wire/commands.js";
import type { SaveAction, SaveList, SaveSummary } from "../../net/wire/http.js";
import type { CampaignEvent } from "../../net/wire/events.js";
import type { CampaignView } from "../../net/wire/view.js";
import { WireFixtures } from "../../net/wire/WireFixtures.js";
import { MoveTestSink, moveTestBoard } from "./MockMoveTest.js";
import type { Play } from "@shared/game/play.js";

export type MockSessionOptions = {
  /** Local link warning preview: degraded | losing | disconnected. */
  connHealth?: string;
  /** Enemy commander link preview on the scoreboard: degraded | losing | disconnected. */
  cmdrHealth?: string;
  /** Own commander lost-connection grace preview. */
  cmdrLost?: boolean;
  /** Commander change notice preview: `handover`, or any other value for an automatic succession. */
  cmdrSuccession?: string;
  /** Live ready battle preview (banner, Surrender). */
  battle?: boolean;
  /** Battle whose server failed to start (banner error, host Retry). */
  battleFailed?: boolean;
  /** Battle cheats preview: the campaign setting on (Surrender and Win on a live battle). */
  cheats?: boolean;
  /** Victory preview: `battle` or `campaign`. */
  victory?: string;
  /** Defeat preview: `battle` or `campaign`. */
  defeat?: string;
  /** Election preview: petition | ballot | join (a ballot the viewer may join) | closed | closing (a ballot that closes after a few seconds) | cooldown. */
  election?: string;
  /** Paused planning preview: side `b` has nobody connected. */
  waiting?: boolean;
  /** Fills each side's fleet to its ship cap on owned worlds, for marker previews. */
  fullFleets?: boolean;
  /** Has the viewer's commander order the first ship after a short delay, for the order notice preview. */
  orderDemo?: boolean;
  /** Times the turn out with no moves after a short delay, for the inaction banner preview. */
  inactionDemo?: boolean;
  /** Has another player post a chat line after a short delay, for the auto-opened chat preview. */
  chatDemo?: boolean;
  /** Loops a commander buy and a turn end with battle and trade income, for the credits ledger preview. */
  creditsDemo?: boolean;
  /** Flies the viewer side's first ship over a lane every loop, for the ship motion preview. */
  moveDemo?: boolean;
  /** Gives the viewer's side the comeback bonus after a short delay: on its first ship (`ship`) or on a respawn (`respawn`). */
  comebackDemo?: string;
  /** Loses the viewer side's fleet and holds it for this many respawn turns, counting one down every few seconds. */
  respawnDemo?: number;
  /** Adds a turn to the respawn demo where no world is free. */
  respawnBlocked?: boolean;
  /** Mode preview: `singleplayer` also drops the planning clock's time limit, as the server does. */
  play?: Play;
  /** History preview: 30 turns of made-up credits, troops and total upgrades per side in place of the fixture's one. */
  longTrends?: boolean;
  /** Move test: enemy ships beside the viewer's first ship, orders that stick, and a Reset button. */
  moveTest?: boolean;
};

/** Delay before the order preview lands, so the first snapshot seeds the notice diff. */
const ORDER_DEMO_MS = 1500;
/** Credits preview: when the buys land, when the turn ends, and how often the loop repeats. */
const CREDITS_BUY_MS = 1500;
const CREDITS_TURN_MS = 6000;
const CREDITS_LOOP_MS = 13000;
/** Move preview: first move after load, then one move each way per loop (room for orbit, turn, wind-up, jump and arrival). */
const MOVE_DEMO_FIRST_MS = 2000;
const MOVE_DEMO_LOOP_MS = 16000;
/** Respawn preview: how long each turn of the wait lasts. */
const RESPAWN_DEMO_TURN_MS = 6000;
/** Ballot length of the closing-election preview. */
const BALLOT_DEMO_MS = 5000;

/** Local link states the mock can preview. */
const LINK_PREVIEWS: Record<string, LocalConnectionHealth> = {
  degraded: { status: "degraded", rttMs: 245, lastOkAt: null },
  losing: { status: "losing", rttMs: 540, lastOkAt: null },
  disconnected: { status: "disconnected", rttMs: null, lastOkAt: null },
};

/** Lines the mock chat opens with, so the chat window has something to show. */
const SAMPLE_CHAT: readonly Omit<ChatLine, "seq" | "at">[] = [
  { channel: "all", side: "b", player: "1", name: "Dev_Empire", text: "Your fleet is lost, rebel scum." },
  { channel: "all", side: "a", player: "2", name: "Wedge_A", text: "We'll see about that at Hoth." },
  { channel: "team", side: "a", player: "3", name: "Porkins_R", text: "I can hold Yavin if someone covers Dantooine." },
];

/** Acks every command at once; the mock view never changes. */
class AckingSink extends CommandSink {
  /** Accepts the command. */
  send(command: Command): CommandTask {
    console.info("[mock] command", command.type);
    return Task.resolve<void, never>(undefined) as CommandTask;
  }
}

/** Fake session used with `?mock` in DEV builds. */
export class MockConquestSession extends ConquestSessionPort {
  private commandSenders = new CampaignCommands(new AckingSink());
  private saveSlots: SaveSummary[] = sampleSaves();
  /** Move test only: puts the starting board back; null otherwise. */
  resetMoveTest: (() => void) | null = null;

  private constructor(private readonly store: ConquestSessionStore) {
    super();
  }

  /** Loads the fixture view the options pick and publishes it as connected. */
  static async create(playerID = "0", options: MockSessionOptions = {}): Promise<MockConquestSession> {
    const loaded = await WireFixtures.instance.view(MockConquestSession.fixtureFor(playerID, options));
    const fixture = MockConquestSession.withElectionPreview(loaded, options.election);
    const shown = options.battleFailed ? MockConquestSession.withFailedServer(fixture) : fixture;
    const paused = options.waiting ? { ...shown, waitingFor: ["b" as const] } : shown;
    const filled = options.fullFleets ? MockConquestSession.withFullFleets(paused) : paused;
    const solo = options.play ? MockConquestSession.asPlay(filled, options.play) : filled;
    const trended = options.longTrends ? MockConquestSession.withLongTrends(solo) : solo;
    const boarded = options.moveTest ? moveTestBoard(trended) : trended;
    const view = options.cheats ? { ...boarded, settings: { ...boarded.settings, battleCheats: true } } : boarded;
    ServerClock.instance.noteServerNow(view.serverTime);
    const store = new ConquestSessionStore(view.you?.id ?? playerID);
    const link = options.connHealth ? LINK_PREVIEWS[options.connHealth] : undefined;
    store.update({
      view,
      version: 1,
      chat: MockConquestSession.sampleChat(view),
      status: link?.status === "disconnected" ? "disconnected" : "connected",
      ...(link ? { localConnection: link } : {}),
    });
    const session = new MockConquestSession(store);
    if (options.moveTest) session.startMoveTest(view);
    if (options.orderDemo) window.setTimeout(() => session.orderFirstShip(), ORDER_DEMO_MS);
    const comeback = options.comebackDemo;
    if (comeback) window.setTimeout(() => session.gainComeback(comeback === "respawn"), ORDER_DEMO_MS);
    const wait = options.respawnDemo;
    if (wait) window.setTimeout(() => session.waitForRespawn(wait, options.respawnBlocked ?? false), ORDER_DEMO_MS);
    if (options.inactionDemo) window.setTimeout(() => session.timeOutIdleTurn(), ORDER_DEMO_MS);
    if (options.chatDemo) window.setTimeout(() => session.postOthersLine(), ORDER_DEMO_MS);
    if (options.creditsDemo) session.loopCreditsDemo(0);
    if (options.moveDemo) window.setTimeout(() => session.loopMoveDemo(), MOVE_DEMO_FIRST_MS);
    if (options.election === "closing") window.setTimeout(() => void session.closeBallot(), BALLOT_DEMO_MS);
    return session;
  }

  /** Makes ship orders stick and lets Reset publish `start` again. */
  private startMoveTest(start: CampaignView): void {
    this.commandSenders = new CampaignCommands(new MoveTestSink(this.store));
    this.resetMoveTest = () => this.store.update({ view: start, version: this.store.getSnapshot().version + 1 });
  }

  /** The view with its ballot closing a few seconds from now (`closing`), open to the viewer (`join`), or calls on a two-turn cooldown (`cooldown`). */
  private static withElectionPreview(view: CampaignView, preview: string | undefined): CampaignView {
    const election = view.election;
    if (!election) return view;
    if (preview === "closing") return { ...view, election: { ...election, ballotEndsAt: view.serverTime + BALLOT_DEMO_MS } };
    if (preview === "join") return { ...view, election: { ...election, canJoinBallot: true } };
    if (preview === "cooldown") {
      return { ...view, election: { ...election, callBlock: "cooldown", cooldownUntilTurn: view.turn + 2 } };
    }
    return view;
  }

  /** Swaps in the closed-ballot election, as the server's close at the deadline would. */
  private async closeBallot(): Promise<void> {
    const closed = await WireFixtures.instance.view("view-ballot-closed");
    const view = this.store.getSnapshot().view;
    if (view) this.store.update({ view: { ...view, election: closed.election } });
  }

  /** Each side gets extra ships on its own worlds that hold none, up to its cap. */
  private static withFullFleets(view: CampaignView): CampaignView {
    const fleets = { ...view.fleets };
    for (const side of ["a", "b"] as const) {
      const fleet = fleets[side];
      const taken = new Set(fleet.ships.map((ship) => ship.planet));
      const free = view.planets.filter((planet) => planet.owner === side && !taken.has(planet.id));
      const extra = free.slice(0, Math.max(0, fleet.maxShips - fleet.ships.length)).map((planet, index) => ({
        ...fleet.ships[0]!,
        id: String(fleet.ships.length + index + 1),
        planet: planet.id,
        order: null,
        votes: { count: 0, myVote: null, voters: [] },
      }));
      fleets[side] = { ...fleet, ships: [...fleet.ships, ...extra] };
    }
    return { ...view, fleets };
  }

  /** Opens the next turn as a timed-out turn with no ship orders would. */
  private timeOutIdleTurn(): void {
    const view = this.store.getSnapshot().view;
    if (view) this.store.update({ view: { ...view, turn: view.turn + 1, lastInaction: view.turn } });
  }

  /** Posts an All line from another seat, as the server would relay it. */
  private postOthersLine(): void {
    const snapshot = this.store.getSnapshot();
    const you = snapshot.view?.you;
    const speaker = SAMPLE_CHAT.find((line) => line.channel === "all" && line.player !== you?.id);
    if (!speaker) return;
    const seq = (snapshot.chat.lines.at(-1)?.seq ?? 0) + 1;
    const line: ChatLine = { ...speaker, seq, at: ServerClock.instance.nowMs(), text: "Moving on Hoth next turn. Hold the line." };
    this.store.update({ chat: snapshot.chat.merge([line]) });
  }

  /** Plays one credits round (buys, then a turn end with income) and schedules the next; the first round also captures Corellia. */
  private loopCreditsDemo(round: number): void {
    window.setTimeout(() => this.buyForCreditsDemo(round), CREDITS_BUY_MS);
    window.setTimeout(() => this.endTurnForCreditsDemo(round), CREDITS_TURN_MS);
    window.setTimeout(() => this.loopCreditsDemo(round + 1), CREDITS_LOOP_MS);
  }

  /** The commander buys a pack and, every other round, a ship, as the server reports them. */
  private buyForCreditsDemo(round: number): void {
    const side = this.store.getSnapshot().view?.you?.side;
    if (!side) return;
    const pack = round % 2 === 0 ? { item: "rebel-rocket-trooper", name: "Rocket Trooper", price: 350 } : { item: "rebel-wookiee-warrior", name: "Wookiee Warrior", price: 250 };
    const events: CampaignEvent[] = [{ type: "itemBought", side, purchase: { ...pack, qty: 5, exhausted: false } }];
    if (round % 2 === 0) events.push({ type: "shipBuilt", side, ship: String(90 + round), planet: "hoth", price: 2700 });
    this.pushCreditsFrame(events, 0, (view) => view);
  }

  /** The turn resolves: battle payouts (and a capture on the first round), trade at its end, then the next turn opens. */
  private endTurnForCreditsDemo(round: number): void {
    const side = this.store.getSnapshot().view?.you?.side;
    if (!side) return;
    const capture = round === 0;
    const events: CampaignEvent[] = [
      ...(capture ? [{ type: "planetCaptured" as const, planet: "corellia", from: side === "a" ? ("b" as const) : ("a" as const), to: side }] : []),
      { type: "creditsEarned", side, amount: 980, source: capture ? "captured" : "conquered", planet: capture ? "corellia" : "ryloth" },
      { type: "creditsEarned", side, amount: 300, source: "defended", planet: "hoth" },
      { type: "creditsEarned", side, amount: 240, source: "attackLost", planet: "kuat" },
      { type: "stockLost", side, owner: "players", item: "rebel-rocket-trooper", name: "Rocket Trooper", count: 5 },
      { type: "stockLost", side, owner: "bots", item: "rebel-rocket-trooper", name: "Rocket Trooper", count: 6 },
      { type: "creditsEarned", side, amount: 150, source: "trade", planet: null },
    ];
    const playback = capture ? 1300 + 300 : 0;
    this.pushCreditsFrame(events, playback, (view) => ({
      ...view,
      turn: view.turn + 1,
      planets: capture ? view.planets.map((planet) => (planet.id === "corellia" ? { ...planet, owner: side } : planet)) : view.planets,
    }));
  }

  /** Publishes one events frame with the treasury moved by its credit events, as the server would. */
  private pushCreditsFrame(events: CampaignEvent[], playbackMs: number, change: (view: CampaignView) => CampaignView): void {
    const snapshot = this.store.getSnapshot();
    const view = snapshot.view;
    const side = view?.you?.side;
    if (!view || !side) return;
    const delta = events.reduce((sum, event) => {
      if (event.type === "creditsEarned") return sum + event.amount;
      if (event.type === "itemBought") return sum - event.purchase.price;
      if (event.type === "shipBuilt") return sum - event.price;
      return sum;
    }, 0);
    const version = snapshot.version + 1;
    const now = ServerClock.instance.nowMs();
    const next = change({ ...view, serverTime: now, treasury: { ...view.treasury, [side]: (view.treasury[side] ?? 0) + delta } });
    this.store.update({ view: next, version, events: snapshot.events.append(version, events, playbackMs, now) });
  }

  /** Resolves a turn that moves the viewer side's first ship over a lane (to an own world when it can), then schedules the next. */
  private loopMoveDemo(): void {
    window.setTimeout(() => this.loopMoveDemo(), MOVE_DEMO_LOOP_MS);
    const view = this.store.getSnapshot().view;
    const side = view?.you?.side;
    if (!view || !side) return;
    const fleet = view.fleets[side];
    const from = fleet.ships[0]?.planet;
    if (!from) return;
    const neighbors = view.galaxy.lanes.filter((pair) => pair.includes(from)).map((pair) => pair.find((id) => id !== from)!);
    const owned = neighbors.filter((id) => view.planets.find((planet) => planet.id === id)?.owner === side);
    const to = owned[0] ?? neighbors[0];
    if (!to) return;
    const ships = fleet.ships.map((row, index) => (index === 0 ? { ...row, planet: to, order: null } : row));
    this.store.update({
      view: { ...view, turn: view.turn + 1, serverTime: ServerClock.instance.nowMs(), fleets: { ...view.fleets, [side]: { ...fleet, ships } } },
      version: this.store.getSnapshot().version + 1,
    });
  }

  /** Gives the viewer side's first ship a move order to a lane neighbor, as its commander would. */
  private orderFirstShip(): void {
    const view = this.store.getSnapshot().view;
    const side = view?.you?.side;
    if (!view || !side) return;
    const fleet = view.fleets[side];
    const ship = fleet.ships[0];
    if (!ship?.planet) return;
    const lane = view.galaxy.lanes.find((pair) => pair.includes(ship.planet!));
    const to = lane?.find((id) => id !== ship.planet);
    if (!to) return;
    const ships = fleet.ships.map((row, index) => (index === 0 ? { ...row, order: to } : row));
    this.store.update({ view: { ...view, fleets: { ...view.fleets, [side]: { ...fleet, ships } } } });
  }

  /** Gives the viewer's side the comeback bonus, shown on its first ship or on that ship respawned as a new one next turn. */
  private gainComeback(respawn: boolean): void {
    const view = this.store.getSnapshot().view;
    const side = view?.you?.side;
    if (!view || !side) return;
    const fleet = view.fleets[side];
    const first = fleet.ships[0];
    if (!first?.planet) return;
    const battle = view.history.length + 1;
    const turn = respawn ? view.turn + 1 : view.turn;
    const reborn = { ...first, id: "99", order: null, regeneratedTurn: turn };
    const ships = respawn ? [reborn, ...fleet.ships.slice(1)] : fleet.ships;
    const comeback = { battle, ship: respawn ? reborn.id : first.id, onRespawn: respawn };
    this.store.update({
      view: { ...view, turn, fleets: { ...view.fleets, [side]: { ...fleet, ships } }, comebacks: { ...view.comebacks, [side]: comeback } },
    });
  }

  /** Opens a turn with the viewer side's ships gone and one waiting `turns`, counts down until it is back, then loses it again. */
  private waitForRespawn(wait: number, blocked: boolean, turns = wait): void {
    const view = this.store.getSnapshot().view;
    const side = view?.you?.side;
    if (!view || !side) return;
    const fleet = view.fleets[side];
    const planet = fleet.respawning?.planet ?? fleet.ships[0]?.planet;
    if (!planet) return;
    const turn = view.turn + 1;
    const back = { id: "99", planet, order: null, destroyed: false, purchasedTurn: null, regeneratedTurn: turn, votes: { count: 0, myVote: null, voters: [] } };
    const waiting = turns >= (blocked ? 0 : 1);
    const next = waiting ? { ...fleet, ships: [], respawning: { id: back.id, planet, turns } } : { ...fleet, ships: [back], respawning: null };
    this.store.update({
      view: { ...view, turn, serverTime: ServerClock.instance.nowMs(), fleets: { ...view.fleets, [side]: next } },
      version: this.store.getSnapshot().version + 1,
    });
    window.setTimeout(() => this.waitForRespawn(wait, blocked, waiting ? turns - 1 : wait), RESPAWN_DEMO_TURN_MS);
  }

  /** The fixture name for a seat and preview options. */
  static fixtureFor(playerID: string, options: MockSessionOptions): string {
    const outcome = options.defeat ?? options.victory;
    if (outcome === "campaign") return options.defeat ? "view-gameover-loser" : "view-gameover-winner";
    if (options.defeat === "battle") return "view-battle-lost";
    if (options.battle || options.battleFailed) return "view-battle";
    if (options.cmdrSuccession) return options.cmdrSuccession === "handover" ? "view-handover" : "view-succession";
    if (options.cmdrLost) return "view-cmdr-lost";
    if (options.cmdrHealth && ["degraded", "losing", "disconnected"].includes(options.cmdrHealth)) {
      return `view-cmdr-${options.cmdrHealth}`;
    }
    if (options.election === "petition") return "view-petition";
    if (options.election === "ballot" || options.election === "closing" || options.election === "join") return "view-ballot";
    if (options.election === "closed" || options.election === "cooldown") return "view-ballot-closed";
    return `view-planning-seat${playerID}`;
  }

  /** The view with 30 turns of made-up trends per side, shaped like a campaign that swings back and forth. */
  private static withLongTrends(view: CampaignView): CampaignView {
    const turns = Array.from({ length: 30 }, (_, index) => index + 1);
    const side = (seed: number) => ({
      turns,
      credits: turns.map((turn) => Math.round(6000 + 2600 * Math.sin(turn / (4 + seed)) + turn * (90 - seed * 40))),
      troops: turns.map((turn) => Math.max(0, Math.round(12 + 9 * Math.sin(turn / 3 + seed)))),
      upgrades: turns.map((turn) => Math.floor((turn + seed * 5) / (3 + seed))),
    });
    return { ...view, trends: { a: side(0), b: side(1) } };
  }

  /**
   * The view as a campaign of mode `play`: co-op puts the team on the viewer's side; singleplayer has no turn timer, so
   * a planning clock carries neither a deadline nor a paused remainder.
   */
  private static asPlay(view: CampaignView, play: Play): CampaignView {
    const hosted = { ...view, hosting: { ...view.hosting, play }, coopSide: play === "coop" ? (view.you?.side ?? "a") : null };
    if (play !== "singleplayer" || !view.clock) return hosted;
    return { ...hosted, clock: { ...view.clock, deadline: null, pausedRemainingMs: null, secondsLeft: 0 } };
  }

  /** The battle view with its server marked failed, as the server shows a launch that did not start. */
  private static withFailedServer(view: CampaignView): CampaignView {
    const kyberError = "The desktop shell is unavailable: connection refused";
    return { ...view, battle: { ...view.battle, kind: "failed", kyberError } };
  }

  /** The sample lines this seat may read, stamped just before the view's time. */
  private static sampleChat(view: CampaignView): ChatHistory {
    const side = view.you?.side ?? null;
    const lines = SAMPLE_CHAT.map((line, index) => ({ ...line, seq: index + 1, at: view.serverTime - (SAMPLE_CHAT.length - index) * 30_000 }));
    return ChatHistory.empty().merge(lines.filter((line) => line.channel === "all" || line.side === side));
  }

  /** Echoes a chat line back as this seat's own, the way the server would. */
  say(channel: ChatChannel, text: string): boolean {
    const snapshot = this.store.getSnapshot();
    const you = snapshot.view?.you;
    if (!you || text.trim() === "") return false;
    if (channel === "team" && !you.side) {
      this.store.update({ chat: snapshot.chat.refused("no-team", Date.now()) });
      return true;
    }
    const seq = (snapshot.chat.lines.at(-1)?.seq ?? 0) + 1;
    const line: ChatLine = { seq, at: ServerClock.instance.nowMs(), channel, side: you.side, player: you.id, name: you.name, text: text.trim() };
    this.store.update({ chat: snapshot.chat.merge([line]) });
    return true;
  }

  /** Typed command senders; every command is acked. */
  get commands(): CampaignCommands {
    return this.commandSenders;
  }

  /** Latest snapshot for hooks. */
  getSnapshot(): ConquestSnapshot {
    return this.store.getSnapshot();
  }

  /** Registers a React external-store listener. */
  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  /** No real server stands behind the mock. */
  seat(): SeatAuth | null {
    return null;
  }

  /** Sample saves kept in memory, so the Save and Load dialogs can be previewed. */
  async saves(action: SaveAction): Promise<Result<SaveList, string>> {
    const turn = this.store.getSnapshot().view?.turn ?? 1;
    const made = (id: string, name: string): SaveSummary => ({ id, name, turn, savedAt: Date.now() });
    if (action.type === "create") this.saveSlots = [made(`mock${this.saveSlots.length}`, action.name), ...this.saveSlots];
    if (action.type === "overwrite") this.saveSlots = [made(action.saveId, action.name), ...this.saveSlots.filter((row) => row.id !== action.saveId)];
    if (action.type === "rename") this.saveSlots = this.saveSlots.map((row) => (row.id === action.saveId ? { ...row, name: action.name } : row));
    if (action.type === "delete") this.saveSlots = this.saveSlots.filter((row) => row.id !== action.saveId);
    return Result.ok({ saves: this.saveSlots });
  }

  /** Marks the mock session disconnected. */
  dispose(): void {
    this.store.update({ status: "disconnected", closedReason: "stopped" });
  }
}

/** Saves the preview opens with, newest first. */
function sampleSaves(): SaveSummary[] {
  const at = (month: number, day: number, hour: number, minute: number) => new Date(2026, month - 1, day, hour, minute).getTime();
  return [
    { id: "mock-c", name: "Before the Hoth assault", turn: 7, savedAt: at(12, 28, 21, 42) },
    { id: "mock-b", name: "New campaign - Turn 5", turn: 5, savedAt: at(12, 27, 14, 5) },
    { id: "mock-a", name: "New campaign - Turn 2", turn: 2, savedAt: at(12, 24, 9, 16) },
  ];
}
