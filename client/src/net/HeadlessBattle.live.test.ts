// @vitest-environment node
// Live, headless two-PC battles: a real gc-master hosted over Direct, two rigs running the shell's real code and their
// own Battlefront with our Kyber.dll and plugin, and one campaign whose battles cover back-to-back battles with both
// games going to the menu after each (staying in the host's server when they cannot load it), leaving mid-battle, and
// going silent so the host times it out. Opt
// in with GC_LIVE_BATTLE=1 (`npm run test:battle`, `npm run test:battle -- -t "<case name>"` for one case); set
// GC_BATTLE_ROUNDS for more back-to-back battles (default 2), GC_MENU_WAIT_ROUNDS (say "5,12,18") for the battles
// after which both games wait GC_MENU_WAIT_SECONDS (default 240) at the menu, and GC_BATTLE_MODS=bfplus to play
// Battlefront+, whose games cannot load the menu. GC_LEVEL_CHURN=<n> runs only a crash repro instead: one battle whose map the host
// reloads n times with the joiner in it (switches such as GC_KITLIM=0 reach both games through the environment); with
// GC_CHURN_AFTER_ROUND_END=1 each reload waits for the round to end and then GC_CHURN_EOR_SECONDS (default 5) on the
// end-of-round screen; GC_CHURN_RELOAD_ON_GAME_END=1 instead reloads the map as soon as the server logs its game ended
// (as stock Kyber loads the next rotation map) and waits GC_CHURN_EOR_SECONDS there. It
// needs EA sign-in and two games on this PC. GC_JOINER_RELAUNCH=1 leaves the joiner without a parked game, so it joins
// through kyber_cli. GC_BATTLE_EDGES=1 runs the edge cases instead of the regular ones: a late join, a leave and rejoin,
// the host's server stopping before the joiner leaves, a leave while loading, sitting a battle out and a crashed joiner
// rejoining (IOI); a late first join, a crashed joiner rejoining and a joiner killed while the server holds (Battlefront+).
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { CampaignSettingsSchema } from "@shared/game/settings.js";
import { HostLaunchConfigBuilder } from "../app/HostLaunchConfigBuilder.js";
import { launchModList, playerLaunchMods } from "../mods/launchMods.js";
import type { ModIdentity } from "../mods/types.js";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import { CampaignTransport } from "./CampaignTransport.js";
import { ConquestApi } from "./ConquestApi.js";
import { ConquestSession } from "./ConquestSession.js";
import { JoinCodes } from "./JoinCodes.js";
import { BattleRig, RigTlsProxyPort, type RigShell } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import { OpaqueJsHostClaim } from "./testing/OpaqueJsHostClaim.js";
import type { CampaignView } from "./wire/view.js";

/** Bootstrap token that registers the host password. */
const BOOTSTRAP = "headless-battle-bootstrap-token!";
/** The host's password. */
const HOST_PASSWORD = "headless-battle-host-password";
const MINUTE = 60_000;
/** The campaign's mods, as a real host's collection syncs them: IOI 7.02 and its compatibility patch (both must be in the mods folder). */
const IOI_MODS = [
  { name: "IOI - Instant Online Improvements V7.02", version: "7.02", fileSize: 35_310_482 },
  { name: "IOI CompatibilityPatch-20250605", version: "1", fileSize: 4_676_110 },
];
/** Battlefront+ 11.1.02a, the pack whose games cannot load the menu and so boot straight into each battle (must be in the mods folder). */
const BFPLUS_MODS = [{ name: "Battlefront Plus", version: "11.1.02a", fileSize: 4_782_587_810 }];
/** The campaign's mods: IOI, or Battlefront+ with GC_BATTLE_MODS=bfplus. */
const CAMPAIGN_MODS = process.env.GC_BATTLE_MODS === "bfplus" ? BFPLUS_MODS : IOI_MODS;
/** True when the campaign's games cannot load the menu: nothing is parked, and a game leaving a battle stays on its server. */
const MENU_LESS = CAMPAIGN_MODS === BFPLUS_MODS;
/** Map reloads the crash repro runs (GC_LEVEL_CHURN); 0 runs the regular cases instead. */
const LEVEL_CHURN = Math.max(0, Number(process.env.GC_LEVEL_CHURN) || 0);
/** True when the edge cases run instead of the regular ones (GC_BATTLE_EDGES=1). */
const EDGES = process.env.GC_BATTLE_EDGES === "1";
/** How long a late joiner waits after its battle is ready before it joins. */
const LATE_JOIN_MS = 60_000;
/** True when each repro reload waits for the round's end-of-round screen (GC_CHURN_AFTER_ROUND_END=1). */
const CHURN_AFTER_ROUND_END = process.env.GC_CHURN_AFTER_ROUND_END === "1";
/** How long the repro stays on the end-of-round screen before a reload (GC_CHURN_EOR_SECONDS, default 5). */
const CHURN_EOR_MS = 1000 * (Number(process.env.GC_CHURN_EOR_SECONDS) || 5);
/** True when the repro reloads the map at once when the game ends, before waiting (GC_CHURN_RELOAD_ON_GAME_END=1). */
const CHURN_RELOAD_ON_GAME_END = process.env.GC_CHURN_RELOAD_ON_GAME_END === "1";
/** The host's Kyber log line when its server's round is over (ServerLevelCompletedMessage). */
const HOST_GAME_ENDED_LINE = "[Server] Game ended, moving to next level";
/** The joiner's Kyber log text when its game loads a level's end-of-round screen. */
const EOR_LINE = "/EOR (";
/** The host's Kyber log line once its server finished loading a level. */
const HOST_LEVEL_LOADED_LINE = "Server level loaded";
/** How long both games stay in each reloaded level before the next reload, so the joiner reaches its spawn screen. */
const CHURN_DWELL_MS = 20_000;
/** How often the watch loop checks the games. */
const WATCH_EVERY_MS = 5_000;
/** The joiner's Kyber log text when it starts joining server `serverId` (a boot's own "Joining server authenticated as" line must not match). */
function joiningLine(serverId: string): string {
  return `[Client] Joining server ${serverId} at `;
}
/** The joiner's Kyber log line once its client is in a level. */
const INGAME_LINE = "Client state changed to Ingame";
/** The joiner's Kyber log line when its client takes a GCR1 reinforcement-limit line off the event stream. */
const LIMITS_LINE = "[GcData] received kind=GCR1 consumed=1";
/** The joiner's Kyber log line when its game starts the menu level after leaving a battle. */
const MENU_LINE = "Starting server Levels/FrontEnd/FrontEnd";
/** The host's Kyber log line when its server accepts a player. */
const HOST_JOINED_LINE = "has authenticated and joined the server";
/** The host's Kyber log line when a player's connection ends for any reason (a leave or a timeout). */
const HOST_LEFT_LINE = "left the server";
/** The host's Kyber log line when its battle server stops and its game returns to the menu; a battle's end must not. */
const HOST_STOPPED_LINE = "Leaving active match and returning to FrontEnd";
/** How long the joiner plays before it leaves or goes silent mid-battle. */
const IN_BATTLE_MS = 20_000;
/** How long both games are watched after a battle before the next step. */
const SETTLE_MS = 45_000;
/** Longest wait, from loading in, for the joiner's limits; a round's first deploy came 30-40 s after loading in (run 33). */
const LIMITS_WAIT_MS = 20_000;
/** Longest wait for the host to drop a joiner that went silent; the engine's own timeout is not checked here. */
const HOST_TIMEOUT_WAIT_MS = 10 * MINUTE;
/** How many battles the back-to-back case plays, from GC_BATTLE_ROUNDS (default 2). */
const BACK_TO_BACK_ROUNDS = Math.max(2, Number(process.env.GC_BATTLE_ROUNDS) || 2);
/** The back-to-back battles after which both games wait long at the menu, from GC_MENU_WAIT_ROUNDS (say "5,12,18"). */
const MENU_WAIT_ROUNDS = new Set((process.env.GC_MENU_WAIT_ROUNDS ?? "").split(",").map(Number).filter((round) => round > 0));
/** How long those waits are, from GC_MENU_WAIT_SECONDS (default 240). */
const MENU_WAIT_MS = 1000 * (Number(process.env.GC_MENU_WAIT_SECONDS) || 240);

/** Prints a timestamped progress line. */
function note(message: string): void {
  console.log(`[headless-battle ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

/** Waits until `ready` holds, running `guard` (which throws on a failure) every `WATCH_EVERY_MS`; throws after `timeoutMs`. */
async function waitFor(ready: () => boolean, label: string, timeoutMs: number, guard: () => void = () => {}): Promise<void> {
  const start = Date.now();
  let guarded = 0;
  while (!ready()) {
    if (Date.now() - guarded >= WATCH_EVERY_MS) {
      guard();
      guarded = Date.now();
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

/** A TCP port free on every interface, for the Direct bind. */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "::", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? done(address.port) : fail(new Error("no port"))));
    });
  });
}

/** The mods a client loads for this campaign's battles, as the map computes them with no picked collection. */
function campaignMods(view: CampaignView): ModIdentity[] {
  return launchModList(playerLaunchMods(view.settings.mods ?? [], undefined, () => false), view.factions, view.settings.expandedMaps ?? false);
}

/** Joins a seat at `origin` and opens its live session. */
async function openSeat(origin: string, matchID: string, name: string, joinCode: string): Promise<ConquestSession> {
  const joined = await ConquestApi.forOrigin(origin).join(matchID, { name });
  if (joined.isErr) throw new Error(`${name}: ${joined.error.error.message}`);
  const opened = await ConquestSession.open({ serverUrl: origin, ...joined.value, displayName: name, joinCode });
  return opened.unwrapOrElse((error) => {
    throw new Error(`${name}: ${error}`);
  });
}

/**
 * Next hop and distance from `from` toward the nearest planet of side `enemy`, by breadth-first search over the lanes.
 * Planets holding an `enemy` ship are skipped: a ship-against-ship fight is always Supremacy, which the 10-kill Blast limit cannot end.
 */
function stepTowardEnemy(view: CampaignView, from: string, enemy: "a" | "b"): { next: string; hops: number } | null {
  const owner = new Map(view.planets.map((planet) => [planet.id, planet.owner]));
  const guarded = new Set(view.fleets[enemy].ships.filter((ship) => !ship.destroyed && ship.planet).map((ship) => ship.planet!));
  const first = new Map<string, string>();
  const queue: Array<{ at: string; hops: number }> = [{ at: from, hops: 0 }];
  const seen = new Set([from, ...guarded]);
  while (queue.length > 0) {
    const { at, hops } = queue.shift()!;
    if (hops > 0 && owner.get(at) === enemy) return { next: first.get(at)!, hops };
    for (const [a, b] of view.galaxy.lanes) {
      const other = a === at ? b : b === at ? a : null;
      if (!other || seen.has(other)) continue;
      seen.add(other);
      first.set(other, hops === 0 ? other : first.get(at)!);
      queue.push({ at: other, hops: hops + 1 });
    }
  }
  return null;
}

/**
 * Moves the attacking side's ship nearest to the other side one lane per turn, both sides ending their turns, until a
 * battle starts. The side holding fewer worlds attacks (side A, the host's, on a tie), so a long run of battles
 * swings worlds back and forth instead of ending the campaign.
 */
async function attack(host: ConquestSession, joiner: ConquestSession, guard: () => void): Promise<void> {
  for (let turn = 0; turn < 12; turn++) {
    const view = host.getSnapshot().view!;
    if (view.battle.kind !== "idle" && view.battle.kind !== "ended") return;
    const worlds = (side: "a" | "b") => view.planets.filter((planet) => planet.owner === side).length;
    const side = worlds("b") < worlds("a") ? "b" : "a";
    const enemy = side === "a" ? "b" : "a";
    const [mover, waiter] = side === "a" ? [host, joiner] : [joiner, host];
    const moves = view.fleets[side].ships
      .filter((ship) => !ship.destroyed && ship.planet)
      .map((ship) => ({ ship, step: stepTowardEnemy(view, ship.planet!, enemy) }))
      .filter((move): move is { ship: (typeof move)["ship"]; step: { next: string; hops: number } } => move.step !== null)
      .sort((left, right) => left.step.hops - right.step.hops);
    const move = moves[0];
    if (!move) throw new Error(`Side ${side.toUpperCase()} has no ship that can reach a side-${enemy.toUpperCase()} planet`);
    note(`turn ${view.turn}: side ${side.toUpperCase()} ship ${move.ship.id} ${move.ship.planet} -> ${move.step.next} (${move.step.hops} lane(s) from side ${enemy.toUpperCase()})`);
    await mover.commands.setOrder(move.ship.id, move.step.next);
    await mover.commands.confirmTurn();
    await waiter.commands.skipTurn();
    await waitFor(
      () => {
        const next = host.getSnapshot().view;
        if (!next) return false;
        const fighting = next.battle.kind !== "idle" && next.battle.kind !== "ended";
        return fighting || (next.phase === "planning" && next.turn > view.turn);
      },
      `turn ${view.turn} to resolve`,
      2 * MINUTE,
      guard,
    );
  }
  throw new Error("No battle started within 12 turns");
}

/** Signs `rig` in to EA and Kyber, once more after a failure (boot sign-in fails now and then; see knowledge/dev-instances.md). */
async function signIn(rig: BattleRig): Promise<string> {
  try {
    return await rig.call<string>("signIn", {}, 5 * MINUTE);
  } catch (error) {
    note(`${rig.name} sign-in failed, retrying: ${error instanceof Error ? error.message : String(error)}`);
    return rig.call<string>("signIn", {}, 5 * MINUTE);
  }
}

/** Throws when a game of either rig exited or logged a crash. */
function checkGames(rigs: BattleRig[]): void {
  for (const rig of rigs) {
    const crashes = rig.crashLines();
    if (crashes.length > 0) throw new Error(`${rig.name} game crashed:\n${crashes.join("\n")}`);
    const dead = rig.deadGames();
    if (dead.length > 0) throw new Error(`${rig.name} game exited: pid ${dead.join(", ")}`);
  }
}

/** Blast's kill target for the test battle (stock 100), set through the plugin's GC_BLAST_SCORE_LIMIT switch on the host's game; the crash repro keeps its battle from ending. */
const BLAST_SCORE_LIMIT = LEVEL_CHURN === 0 ? (EDGES ? "30" : "10") : CHURN_AFTER_ROUND_END ? "3" : "1000";

/** Id of the test galaxy: the classic galaxy with every world fought as Blast on Death Star II. */
const BLAST_GALAXY_ID = "headless-blast";

/** Writes the Blast-only test galaxy into gc-master's user galaxy folder `dir`. */
function writeBlastGalaxy(dir: string): void {
  const classic = JSON.parse(readFileSync(resolve(__dirname, "../../../content/galaxies/classic-galaxy.galaxy.json"), "utf8"));
  const blast = { map: "Death Star II", gamemode: "Blast" };
  // Only capturable worlds have a battle; hyperspace junctions keep none. Side B also holds every unowned world: classic
  // gives it three, and once side A wins two of them the last sits under B's fleet, too few targets for four battles.
  const planets = classic.planets.map((planet: Record<string, unknown>) =>
    planet.battle ? { ...planet, owner: planet.owner ?? "b", battle: { options: [{ ...blast, weight: 1 }] } } : planet,
  );
  const galaxy = { ...classic, id: BLAST_GALAXY_ID, name: "Headless Blast", planets, fallbackBattle: blast };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${BLAST_GALAXY_ID}.galaxy.json`), JSON.stringify(galaxy, null, 2));
}


/** The live campaign every case plays its battles in: both PCs' rigs, their map sessions, and the battles' mods. */
type Campaign = {
  hostRig: BattleRig;
  joinerRig: BattleRig;
  rigs: BattleRig[];
  host: ConquestSession;
  joiner: ConquestSession;
  mods: ModIdentity[];
  /** True while the joiner's game is still in the host's server from the last battle, which a level change carries along. */
  joinerStays: boolean;
};

/** Where both games' Kyber logs stood at some point, as text lengths. */
type LogMarks = { joinerMark: number; hostMark: number };

/** A ready battle: the history count before it, and where both Kyber logs stood before the host's level change. */
type ReadyBattle = LogMarks & { historyBefore: number };

/** Throws when a game of the campaign's rigs exited or logged a crash. */
function guardGames(campaign: Campaign): () => void {
  return () => checkGames(campaign.rigs);
}

/** True once gc-master recorded a result after `historyBefore` battles. */
function battleOver(campaign: Campaign, historyBefore: number): boolean {
  const battle = campaign.joiner.getSnapshot().view?.battle;
  return battle?.kind === "ended" || (battle?.historyCount ?? 0) > historyBefore;
}

/** Waits for the planning phase, then attacks until a battle server is ready. */
async function startBattle(campaign: Campaign): Promise<ReadyBattle> {
  const guard = guardGames(campaign);
  const marks = logMarks(campaign);
  await waitFor(
    () => {
      const view = campaign.host.getSnapshot().view;
      if (view?.phase === "gameover") throw new Error("The campaign ended before the next battle");
      return view?.phase === "planning";
    },
    "the planning phase",
    5 * MINUTE,
    guard,
  );
  const historyBefore = campaign.host.getSnapshot().view!.battle.historyCount;
  await attack(campaign.host, campaign.joiner, guard);
  const battleKind = () => campaign.joiner.getSnapshot().view?.battle.kind;
  await waitFor(() => battleKind() === "ready" || battleKind() === "failed", "battle server", 15 * MINUTE, guard);
  const battle = campaign.joiner.getSnapshot().view!.battle;
  if (battle.kind === "failed") throw new Error(`battle server failed: ${battle.kyberError ?? "no reason"}`);
  note(`battle ${historyBefore + 1} ready: ${battle.map} ${battle.mode} on ${battle.planet}`);
  return { historyBefore, ...marks };
}

/**
 * Joins the ready battle from the joiner's game as the map does. A joiner from the menu joins the host's server; one
 * still in it from the last battle is carried to the new level, so its join is skipped.
 */
async function joinBattle(campaign: Campaign, battle: ReadyBattle): Promise<void> {
  const guard = guardGames(campaign);
  const { joinerMark, hostMark } = battle;
  const ticket = await BattleJoinTicket.fetch(campaign.joiner.seat()!);
  if (ticket.isErr) throw ticket.error;
  await campaign.joinerRig.join(ticket.value.serverId, ticket.value.password, campaign.mods);
  if (campaign.joinerStays) {
    await waitFor(() => campaign.joinerRig.logHasSince(joinerMark, INGAME_LINE), "the staying joiner in the host's new level", 10 * MINUTE, guard);
    expect(campaign.joinerRig.logHasSince(joinerMark, joiningLine(ticket.value.serverId)), "the staying joiner joined again").toBe(false);
  } else {
    const joining = joiningLine(ticket.value.serverId);
    await waitFor(() => campaign.joinerRig.logHasSince(joinerMark, joining, INGAME_LINE), "the joiner in the host's level", 10 * MINUTE, guard);
    await waitFor(() => campaign.hostRig.logHasSince(hostMark, HOST_JOINED_LINE), "the host to accept the joiner", MINUTE, guard);
  }
  // The client enforces the limits itself, so they must be there before the player picks a kit on the deploy screen.
  const ingameAt = Date.now();
  await waitFor(() => campaign.joinerRig.logHasSince(joinerMark, LIMITS_LINE), "the joiner's limits after loading in", LIMITS_WAIT_MS, guard);
  note(`joiner is in the host's server; its limits arrived ${Math.round((Date.now() - ingameAt) / 1000)} s after loading in`);
}

/** Waits for gc-master to record the battle's result, failing on a crash or a failed battle; returns the ended view. */
async function waitForBattleEnd(campaign: Campaign, historyBefore: number): Promise<CampaignView> {
  const started = Date.now();
  let lastMinute = 0;
  await waitFor(() => battleOver(campaign, historyBefore), "the battle to end", 30 * MINUTE, () => {
    checkGames(campaign.rigs);
    const battle = campaign.joiner.getSnapshot().view?.battle;
    // gc-master marks the battle failed when the plugin reports an abort or no winner; that never turns into "ended".
    if (battle?.kind === "failed") throw new Error(`battle failed: ${battle.kyberError ?? "no reason"}`);
    const minute = Math.floor((Date.now() - started) / MINUTE);
    if (minute > lastMinute) {
      lastMinute = minute;
      note(`battle running ${minute} min, view ${battle?.kind}`);
    }
  });
  const ended = campaign.joiner.getSnapshot().view!;
  note(`battle ended: winner ${ended.battle.winner ?? "none"}, phase ${ended.phase}`);
  return ended;
}

/** Leaves the battle as the map does and waits for the joiner's game to load the menu again. */
async function leaveToMenu(campaign: Campaign): Promise<void> {
  const mark = campaign.joinerRig.logText().length;
  await campaign.joinerRig.call("leave", {}, 2 * MINUTE);
  await waitFor(() => campaign.joinerRig.logHasSince(mark, MENU_LINE, INGAME_LINE), "the joiner's game back at the menu", 3 * MINUTE, guardGames(campaign));
  campaign.joinerStays = false;
  note("joiner's game is back at the menu");
}

/** Has the host reload `map` in `mode` and waits until its server and the joiner are in the new level. */
async function reloadMap(campaign: Campaign, map: string, mode: string, label: string): Promise<void> {
  const marks = logMarks(campaign);
  await campaign.hostRig.call("console", { line: `Kyber.LoadLevel ${map} ${mode}` });
  await waitFor(
    () => campaign.hostRig.logHasSince(marks.hostMark, HOST_LEVEL_LOADED_LINE) && campaign.joinerRig.logHasSince(marks.joinerMark, INGAME_LINE),
    label,
    3 * MINUTE,
    guardGames(campaign),
  );
}

/** Where both Kyber logs stand now. */
function logMarks(campaign: Campaign): LogMarks {
  return { joinerMark: campaign.joinerRig.logText().length, hostMark: campaign.hostRig.logText().length };
}

/** Fails when, since `marks`, the host's game went to the menu, the joiner's did, or the host dropped the joiner. */
function expectStayed(campaign: Campaign, marks: LogMarks, when: string): void {
  expect(campaign.hostRig.logHasSince(marks.hostMark, HOST_STOPPED_LINE), `the host's game went to the menu ${when}`).toBe(false);
  expect(campaign.joinerRig.logHasSince(marks.joinerMark, MENU_LINE), `the joiner's game went to the menu ${when}`).toBe(false);
  expect(campaign.hostRig.logHasSince(marks.hostMark, HOST_LEFT_LINE), `the host dropped the joiner ${when}`).toBe(false);
}

/** Leaves a battle that is over as the map does, for games whose mods cannot load the menu: they stay in the host's server. */
async function stayOnServer(campaign: Campaign): Promise<void> {
  await campaign.joinerRig.call("leave", {}, MINUTE);
  campaign.joinerStays = true;
}

/** Fails when the battle already ended, since `step` needs it running. */
function expectRunning(campaign: Campaign, { historyBefore }: ReadyBattle, step: string): void {
  if (battleOver(campaign, historyBefore)) throw new Error(`The battle ended before ${step}; raise BLAST_SCORE_LIMIT`);
}

/** The same battle with both logs marked now, for a second join into it. */
function rejoinable(campaign: Campaign, battle: ReadyBattle): ReadyBattle {
  return { ...battle, ...logMarks(campaign) };
}

/** Kills the joiner's games, as when its PC's Battlefront crashes, so its next join relaunches the game. */
function crashJoiner(campaign: Campaign): number[] {
  const killed = campaign.joinerRig.liveGames();
  for (const pid of killed) campaign.joinerRig.endGame(pid);
  campaign.joinerStays = false;
  note(`killed the joiner's game (pid ${killed.join(", ") || "none"})`);
  return killed;
}

/** Sends the joiner's leave as the map does when a battle ends, for a joiner that is not in it; its game must stay up. */
async function leaveWhileOut(campaign: Campaign): Promise<void> {
  await campaign.joinerRig.call("leave", {}, 2 * MINUTE);
  expect(campaign.joinerRig.liveGames().length, "the joiner's game is still running").toBeGreaterThan(0);
}

/** Waits until the host's game, sent by gc-master's stop, left its battle server for the menu since `hostMark`. */
async function waitForHostAtMenu(campaign: Campaign, hostMark: number): Promise<void> {
  await waitFor(() => campaign.hostRig.logHasSince(hostMark, HOST_STOPPED_LINE), "the host's game back at the menu", 3 * MINUTE, guardGames(campaign));
  note("host's game is back at the menu");
}

/** Keeps watching both games for `ms`, failing on a crash or an exit. */
async function watchGames(campaign: Campaign, ms: number, label: string): Promise<void> {
  const start = Date.now();
  await waitFor(() => Date.now() - start > ms, label, ms + MINUTE, guardGames(campaign));
  checkGames(campaign.rigs);
}

/** Lets the joiner play for `IN_BATTLE_MS`, then fails if the battle already ended, since a mid-battle case needs it running. */
async function playMidBattle(campaign: Campaign, { historyBefore }: ReadyBattle): Promise<void> {
  await watchGames(campaign, IN_BATTLE_MS, "the joiner to play");
  if (battleOver(campaign, historyBefore)) throw new Error("The battle ended before the mid-battle step; raise BLAST_SCORE_LIMIT");
}

/** Hosts a Direct campaign on one rig, joins it from the other, starts it, and parks both games with its mods. */
async function openCampaign(rigs: BattleRig[], sessions: ConquestSession[], started: (master: GcMaster) => void): Promise<Campaign> {
  const work = mkdtempSync(join(tmpdir(), "gc-headless-battle-"));
  note(`work folder ${work}`);
  const hostRig = await BattleRig.start("host", join(work, "host"), { env: { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT } });
  rigs.push(hostRig);
  const joinerRig = await BattleRig.start("joiner", join(work, "joiner"));
  rigs.push(joinerRig);
  note(`signed in: host ${await signIn(hostRig)}, joiner ${await signIn(joinerRig)}`);

  // The host PC: battle shell, then gc-master as the app launches it for a Direct campaign.
  const shell = await hostRig.call<RigShell>("hostShell");
  const port = await freePort();
  // Bots fill each team to its cap, as on the hosts that crashed; the shipped default has no bots, so idle humans never end a battle.
  // Every world is Blast and the host's plugin lowers its kill target, so a battle ends in minutes.
  writeBlastGalaxy(join(work, "galaxies"));
  const settings = CampaignSettingsSchema.parse({
    ...shippedDefaults,
    name: "Headless battle",
    galaxyId: BLAST_GALAXY_ID,
    botFillCapacity: true,
    mods: CAMPAIGN_MODS,
  });
  const draft = { ...settings, network: { mode: "direct" as const, port } };
  const config = HostLaunchConfigBuilder.instance.build({ draft, bootstrapToken: BOOTSTRAP, network: draft.network });
  const launch = { ...config, galaxies: { userDir: join(work, "galaxies") }, factions: { userDir: join(work, "factions") } };
  const master = await GcMaster.start(launch, {
    GC_SHELL_BATTLE_URL: shell.url,
    GC_SHELL_TOKEN: shell.token,
    GC_LOCAL_PLUGIN_DIR: shell.pluginDir,
  });
  started(master);
  const { matchID, certFingerprint, bindHost } = master.ready;
  if (!certFingerprint) throw new Error(`gc-master started without TLS on a Direct bind: ${JSON.stringify(master.ready)}`);
  const hostOrigin = await hostRig.call<string>("hostProxy", { bindHost, port, fingerprint: certFingerprint });
  const joinCode = JoinCodes.instance.format({ publicAddress: `[::1]:${port}`, alternates: [`127.0.0.1:${port}`], matchID, fingerprint: certFingerprint });
  note(`gc-master on port ${port} (bind ${bindHost}), host map at ${hostOrigin}`);

  const host = await openSeat(hostOrigin, matchID, "HostPC", joinCode);
  sessions.push(host);
  const { playerID, credentials } = host.seat()!;
  const claimed = await new OpaqueJsHostClaim().claimRemote(hostOrigin, HOST_PASSWORD, BOOTSTRAP, { matchID, playerID, credentials });
  if (claimed.isErr) throw new Error(claimed.error);
  await waitFor(() => host.getSnapshot().localPlayer?.isHost === true, "host flag", MINUTE);

  // The joiner PC: the Direct join code through its own pinned proxy, as JoinFlow does.
  const resolved = await new CampaignTransport(new RigTlsProxyPort(joinerRig)).resolve(joinCode);
  if (resolved.isErr) throw new Error(`join code: ${resolved.error}`);
  const joiner = await openSeat(resolved.value.origin, resolved.value.matchID, "JoinPC", joinCode);
  sessions.push(joiner);
  note(`joiner reached the campaign through ${resolved.value.origin}`);

  await host.commands.switchSide("a");
  await joiner.commands.switchSide("b");
  await host.commands.start();
  await waitFor(() => host.getSnapshot().view?.phase === "planning", "planning", MINUTE);
  const mods = campaignMods(host.getSnapshot().view!);
  note(`campaign started; battle mods: ${mods.map((mod) => mod.name).join(", ") || "none"}`);
  // Both PCs have the campaign's mods (the rigs load them from this PC's mods folder). Report it as ModSyncHost does:
  // a side with no synced player cannot plan.
  const sync = { synced: settings.mods.length, total: settings.mods.length, status: "synced" as const };
  await host.commands.reportModSync(sync);
  await joiner.commands.reportModSync(sync);
  await waitFor(() => host.getSnapshot().view?.waitingFor.length === 0, "both sides' mods synced", MINUTE);

  // Both PCs park Battlefront on entering the map. One after the other: the rigs share LOCALAPPDATA, so parking
  // both at once races on staging the plugin into the same folder, which two real PCs never do.
  if (MENU_LESS) {
    note("these mods cannot load the menu: no game is parked, the first battle boots both");
  } else {
    const hostGame = await hostRig.park(mods);
    const joinerGame = JOINER_RELAUNCH ? "none (joins through kyber_cli)" : await joinerRig.park(mods);
    note(`parked games: host pid ${hostGame}, joiner pid ${joinerGame}`);
  }
  const campaign = { hostRig, joinerRig, rigs: [hostRig, joinerRig], host, joiner, mods, joinerStays: false };
  checkGames(campaign.rigs);
  return campaign;
}

/** True when the joiner parks no game (GC_JOINER_RELAUNCH=1), so its battle join relaunches Battlefront through `kyber_cli start_game --server-id`. */
const JOINER_RELAUNCH = process.env.GC_JOINER_RELAUNCH === "1";

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

// The cases share one campaign and run in order; the silent-joiner case kills the joiner's game, so it stays last.
describe.skipIf(!enabled)("Headless two-PC battles over Direct (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  let master: GcMaster | undefined;
  let campaign: Campaign | undefined;

  beforeAll(async () => {
    campaign = await openCampaign(rigs, sessions, (started) => (master = started));
  }, 40 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    await master?.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  /** The campaign, or a failure that names the broken setup. */
  function live(): Campaign {
    if (!campaign) throw new Error("The campaign setup failed");
    return campaign;
  }

  it.runIf(!EDGES && LEVEL_CHURN > 0)("survives repeated map reloads with the joiner in the match", { timeout: (2 * LEVEL_CHURN + 20) * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const { map, mode } = run.joiner.getSnapshot().view!.battle;
    if (!map || !mode) throw new Error("The ready battle has no map or mode");
    for (let reload = 1; reload <= LEVEL_CHURN; reload++) {
      const marks = logMarks(run);
      if (CHURN_AFTER_ROUND_END) {
        await waitFor(() => run.joinerRig.logHasSince(marks.joinerMark, EOR_LINE), `round end before reload ${reload}`, 10 * MINUTE, guardGames(run));
        if (CHURN_RELOAD_ON_GAME_END) {
          await waitFor(() => run.hostRig.logHasSince(marks.hostMark, HOST_GAME_ENDED_LINE), `game end before reload ${reload}`, 5 * MINUTE, guardGames(run));
          await reloadMap(run, map, mode, `the stock-style reload after game end ${reload}`);
        }
        await watchGames(run, CHURN_EOR_MS, `the wait before reload ${reload}`);
      }
      await reloadMap(run, map, mode, `map reload ${reload}`);
      await watchGames(run, CHURN_DWELL_MS, `both games in reload ${reload}`);
      note(`map reload ${reload} of ${LEVEL_CHURN}: both games survived`);
    }
  });

  it.skipIf(EDGES || LEVEL_CHURN > 0)("plays battles back to back, both games going to the menu after each (staying on the server when they cannot load it)", { timeout: (25 * BACK_TO_BACK_ROUNDS + 10) * MINUTE + MENU_WAIT_ROUNDS.size * MENU_WAIT_MS }, async () => {
    const run = live();
    let joined: LogMarks | undefined;
    for (let round = 1; round <= BACK_TO_BACK_ROUNDS; round++) {
      const battle = await startBattle(run);
      await joinBattle(run, battle);
      // Games that cannot load the menu ran the last battle's end, the host's level change and this join on the server.
      if (MENU_LESS && joined) expectStayed(run, joined, `between battles ${round - 1} and ${round}`);
      joined = logMarks(run);
      const ended = await waitForBattleEnd(run, battle.historyBefore);
      // The battle is over: the joiner leaves as the map does, and gc-master's stop sends the host's game to the menu.
      if (MENU_LESS) {
        await stayOnServer(run);
      } else {
        await leaveToMenu(run);
        await waitForHostAtMenu(run, joined.hostMark);
      }
      await watchGames(run, SETTLE_MS, "games to settle after the battle");
      expect(ended.battle.historyCount, `battle ${round} recorded`).toBeGreaterThan(battle.historyBefore);
      // A remote player sees the campaign's limits only when these lines reach their client, in every battle it plays.
      expect(run.joinerRig.logHasSince(battle.joinerMark, LIMITS_LINE), `the joiner's client got its limits in battle ${round}`).toBe(true);
      note(`battle ${round}: both games survived the battle and the return to the menu`);
      if (MENU_WAIT_ROUNDS.has(round)) await watchGames(run, MENU_WAIT_MS, `a long wait at the menu after battle ${round}`);
    }
    if (MENU_LESS) expectStayed(run, joined!, `after battle ${BACK_TO_BACK_ROUNDS}`);
  });

  // A game whose mods cannot load the menu has no menu to leave to: the shell keeps it on its server.
  it.skipIf(EDGES || MENU_LESS || LEVEL_CHURN > 0)("leaves mid-battle, and the host plays the battle on to its end", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await playMidBattle(run, battle);
    const leftAt = Date.now();
    const leaveMark = run.hostRig.logText().length;
    await leaveToMenu(run);
    await waitFor(() => run.hostRig.logHasSince(leaveMark, HOST_LEFT_LINE), "the host to drop the joiner", 2 * MINUTE, guardGames(run));
    note(`host dropped the joiner ${Math.round((Date.now() - leftAt) / 1000)} s after its leave`);
    const ended = await waitForBattleEnd(run, battle.historyBefore);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
    expect(ended.battle.historyCount).toBeGreaterThan(battle.historyBefore);
  });

  // Edge cases (GC_BATTLE_EDGES=1). They share the campaign and run in order; the crashed-joiner case leaves a game the
  // join relaunched, so it comes last on IOI.
  const IOI_EDGE = EDGES && !MENU_LESS;
  const BFPLUS_EDGE = EDGES && MENU_LESS;

  /** Ends a battle the joiner played: it leaves as the map does, to the menu or (Battlefront+) staying on the server. */
  async function finishJoined(run: Campaign, battle: ReadyBattle): Promise<void> {
    await waitForBattleEnd(run, battle.historyBefore);
    if (MENU_LESS) {
      await stayOnServer(run);
    } else {
      await leaveToMenu(run);
      await waitForHostAtMenu(run, battle.hostMark);
    }
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  }

  it.runIf(EDGES)("joins a battle that has been running for a minute", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await watchGames(run, LATE_JOIN_MS, "the late joiner's wait");
    expectRunning(run, battle, "the late join");
    await joinBattle(run, battle);
    await finishJoined(run, battle);
  });

  it.runIf(IOI_EDGE)("leaves mid-battle and rejoins the same battle", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await playMidBattle(run, battle);
    await leaveToMenu(run);
    expectRunning(run, battle, "the rejoin");
    const again = rejoinable(run, battle);
    await joinBattle(run, again);
    note("joiner rejoined the battle it left");
    await finishJoined(run, again);
  });

  it.runIf(IOI_EDGE)("survives the host's server stopping before the joiner leaves", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const joinerMark = run.joinerRig.logText().length;
    await waitForBattleEnd(run, battle.historyBefore);
    // The map's leave comes late here, as on a PC whose app was slow: gc-master's stop takes the host's server down first.
    await waitForHostAtMenu(run, battle.hostMark);
    await run.joinerRig.call("leave", {}, 2 * MINUTE);
    await waitFor(() => run.joinerRig.logHasSince(joinerMark, MENU_LINE, INGAME_LINE), "the joiner's game back at the menu", 3 * MINUTE, guardGames(run));
    run.joinerStays = false;
    const steppedAside = run.joinerRig.logHasSince(joinerMark, "Connection already closing");
    note(`joiner reached the menu after the host's server stopped (Kyber stepped aside for the game's own disconnect: ${steppedAside})`);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  });

  it.runIf(IOI_EDGE)("leaves while the battle's level is still loading", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    const ticket = await BattleJoinTicket.fetch(run.joiner.seat()!);
    if (ticket.isErr) throw ticket.error;
    await run.joinerRig.join(ticket.value.serverId, ticket.value.password, run.mods);
    const loading = !run.joinerRig.logHasSince(battle.joinerMark, joiningLine(ticket.value.serverId), INGAME_LINE);
    note(`joiner started joining; leaving while ${loading ? "still loading" : "already in (the load beat the leave)"}`);
    await leaveToMenu(run);
    await waitForBattleEnd(run, battle.historyBefore);
    await leaveWhileOut(run);
    await waitForHostAtMenu(run, battle.hostMark);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  });

  it.runIf(IOI_EDGE)("sits a battle out at the menu", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    const ticket = await BattleJoinTicket.fetch(run.joiner.seat()!);
    if (ticket.isErr) throw ticket.error;
    await waitForBattleEnd(run, battle.historyBefore);
    await leaveWhileOut(run);
    await waitForHostAtMenu(run, battle.hostMark);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
    expect(run.joinerRig.logHasSince(battle.joinerMark, joiningLine(ticket.value.serverId)), "the sitting-out joiner joined").toBe(false);
  });

  it.runIf(EDGES)("rejoins through a relaunch after the joiner's game crashes mid-battle", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await playMidBattle(run, battle);
    crashJoiner(run);
    expectRunning(run, battle, "the relaunch rejoin");
    const again = rejoinable(run, battle);
    await joinBattle(run, again);
    note("relaunched joiner is back in the battle");
    await finishJoined(run, again);
  });

  it.runIf(BFPLUS_EDGE)("relaunches a joiner whose game was killed while the server held", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    if (!run.joinerStays) throw new Error("The joiner is not on the host's server from the last battle");
    crashJoiner(run);
    await watchGames(run, SETTLE_MS, "the host holding without the joiner");
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await finishJoined(run, battle);
  });

  it.skipIf(EDGES || LEVEL_CHURN > 0)("times out a joiner whose game stops answering, and the host plays the battle on to its end", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    const { historyBefore, hostMark } = battle;
    await joinBattle(run, battle);
    // A joiner still in the host's server from the last battle never logs a fresh join on the host, so the drop is
    // looked for after it is in.
    const joinedMark = run.hostRig.logText().length;
    await playMidBattle(run, battle);
    const silent = run.joinerRig.liveGames();
    for (const pid of silent) run.joinerRig.freezeGame(pid);
    const frozenAt = Date.now();
    note(`froze the joiner's game (pid ${silent.join(", ")}); waiting for the host to time it out`);
    await waitFor(() => run.hostRig.logHasSince(joinedMark, HOST_LEFT_LINE), "the host to time out the silent joiner", HOST_TIMEOUT_WAIT_MS, () => {
      checkGames(run.rigs);
      if (battleOver(run, historyBefore) || run.hostRig.logHasSince(hostMark, HOST_STOPPED_LINE)) {
        throw new Error("The battle ended before the host timed out the joiner; raise BLAST_SCORE_LIMIT so the battle outlasts the timeout");
      }
    });
    note(`host timed out the silent joiner after ${Math.round((Date.now() - frozenAt) / 1000)} s`);
    for (const pid of silent) run.joinerRig.endGame(pid);
    const ended = await waitForBattleEnd(run, historyBefore);
    await watchGames(run, SETTLE_MS, "the host's game to settle after the battle");
    expect(ended.battle.historyCount).toBeGreaterThan(historyBefore);
  });
});
