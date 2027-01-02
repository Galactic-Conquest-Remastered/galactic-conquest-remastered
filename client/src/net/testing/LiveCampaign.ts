// Shared driver for the live headless battle tests: a Direct campaign on a real gc-master, two battle rigs as two PCs,
// and the steps of a battle (attack, join, end, leave) with crash and exit checks on both games.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { CampaignSettingsSchema } from "@shared/game/settings.js";
import { HostLaunchConfigBuilder } from "../../app/HostLaunchConfigBuilder.js";
import { launchModList, playerLaunchMods } from "../../mods/launchMods.js";
import type { ModIdentity } from "../../mods/types.js";
import { BattleJoinTicket } from "../BattleJoinTicket.js";
import { CampaignTransport } from "../CampaignTransport.js";
import { ConquestApi } from "../ConquestApi.js";
import { ConquestSession } from "../ConquestSession.js";
import { JoinCodes } from "../JoinCodes.js";
import type { CampaignView } from "../wire/view.js";
import { BattleRig, RigTlsProxyPort, type RigShell } from "./BattleRig.js";
import { GcMaster } from "./GcMaster.js";
import { hasBattlefrontPlus } from "../../mods/catalog/ModCatalogStore.js";
import { OpaqueJsHostClaim } from "./OpaqueJsHostClaim.js";

/** Bootstrap token that registers the host password. */
export const BOOTSTRAP = "headless-battle-bootstrap-token!";
/** The host's password. */
export const HOST_PASSWORD = "headless-battle-host-password";
export const MINUTE = 60_000;
/** The campaign's mods, as a real host's collection syncs them: IOI 7.02 and its compatibility patch (both must be in the mods folder). */
export const IOI_MODS = [
  { name: "IOI - Instant Online Improvements V7.02", version: "7.02", fileSize: 35_310_482 },
  { name: "IOI CompatibilityPatch-20250605", version: "1", fileSize: 4_676_110 },
];
/** Battlefront+ 11.2.6 (must be in the mods folder). The shop does not support it, so its campaigns run with the shop off. */
export const BFPLUS_MODS = [{ name: "Battlefront Plus", version: "11.2.6", fileSize: 4_834_054_766 }];
/** True when a battle with these mods sends the joiner the shop's limits: a Battlefront+ campaign runs with the shop off and sends none. */
export function limitsExpected(mods: ReadonlyArray<{ name: string }>): boolean {
  return !hasBattlefrontPlus(mods);
}
/** How often the watch loop checks the games. */
const WATCH_EVERY_MS = 5_000;
/** The joiner's Kyber log line once its client is in a level. */
export const INGAME_LINE = "Client state changed to Ingame";
/** The joiner's Kyber log line when its client takes a GCR1 reinforcement-limit line off the event stream. */
export const LIMITS_LINE = "[GcData] received kind=GCR1 consumed=1";
/** The joiner's Kyber log line when its game starts the menu level after leaving a battle. */
export const MENU_LINE = "Starting server Levels/FrontEnd/FrontEnd";
/** The host's Kyber log line when its server accepts a player. */
export const HOST_JOINED_LINE = "has authenticated and joined the server";
/** The host's Kyber log line when a player's connection ends for any reason (a leave or a timeout). */
export const HOST_LEFT_LINE = "left the server";
/** The host's Kyber log line once its server finished loading a level. */
export const HOST_LEVEL_LOADED_LINE = "Server level loaded";
/** The host's Kyber log line when its battle server stops and its game returns to the menu; a battle's end must not. */
export const HOST_STOPPED_LINE = "Leaving active match and returning to FrontEnd";
/** How long the joiner plays before it leaves or goes silent mid-battle. */
export const IN_BATTLE_MS = 20_000;
/** How long both games are watched after a battle before the next step. */
export const SETTLE_MS = 45_000;
/** Longest wait, from loading in, for the joiner's limits; a round's first deploy came 30-40 s after loading in (run 33). */
const LIMITS_WAIT_MS = 20_000;

/** The joiner's Kyber log text when it starts joining server `serverId` (a boot's own "Joining server authenticated as" line must not match). */
export function joiningLine(serverId: string): string {
  return `[Client] Joining server ${serverId} at `;
}

/** Prints a timestamped progress line. */
export function note(message: string): void {
  console.log(`[headless-battle ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

/** Waits until `ready` holds, running `guard` (which throws on a failure) every `WATCH_EVERY_MS`; throws after `timeoutMs`. */
export async function waitFor(ready: () => boolean, label: string, timeoutMs: number, guard: () => void = () => {}): Promise<void> {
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
export function campaignMods(view: CampaignView): ModIdentity[] {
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
 * Planets holding an `enemy` ship are skipped: a ship-against-ship fight is always Supremacy, which a test's kill limit cannot end.
 */
export function stepTowardEnemy(view: CampaignView, from: string, enemy: "a" | "b"): { next: string; hops: number } | null {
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
export async function signIn(rig: BattleRig): Promise<string> {
  try {
    return await rig.call<string>("signIn", {}, 5 * MINUTE);
  } catch (error) {
    note(`${rig.name} sign-in failed, retrying: ${error instanceof Error ? error.message : String(error)}`);
    return rig.call<string>("signIn", {}, 5 * MINUTE);
  }
}

/** Throws when a game of either rig exited or logged a crash. */
export function checkGames(rigs: BattleRig[]): void {
  for (const rig of rigs) {
    const crashes = rig.crashLines();
    if (crashes.length > 0) throw new Error(`${rig.name} game crashed:\n${crashes.join("\n")}`);
    const dead = rig.deadGames();
    if (dead.length > 0) throw new Error(`${rig.name} game exited: pid ${dead.join(", ")}`);
  }
}

/** One battle a test galaxy fights on every capturable world: a map and mode from the map catalog. */
export type TestBattle = { map: string; gamemode: string };

/** Writes a test galaxy `id` into gc-master's user galaxy folder `dir`: the classic galaxy with every world fought as `battle`. */
export function writeTestGalaxy(dir: string, id: string, name: string, battle: TestBattle): void {
  const classic = JSON.parse(readFileSync(resolve(__dirname, "../../../../content/galaxies/classic-galaxy.galaxy.json"), "utf8"));
  // Only capturable worlds have a battle; hyperspace junctions keep none. Side B also holds every unowned world: classic
  // gives it three, and once side A wins two of them the last sits under B's fleet, too few targets for four battles.
  const planets = classic.planets.map((planet: Record<string, unknown>) =>
    planet.battle ? { ...planet, owner: planet.owner ?? "b", battle: { options: [{ ...battle, weight: 1 }] } } : planet,
  );
  const galaxy = { ...classic, id, name, planets, fallbackBattle: battle };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.galaxy.json`), JSON.stringify(galaxy, null, 2));
}

/** The live campaign a file's cases play their battles in: both PCs' rigs, their map sessions, and the battles' mods. */
export type Campaign = {
  /** True when the campaign was made with the shop off, so no limits are sent. */
  shopOff: boolean;
  hostRig: BattleRig;
  joinerRig: BattleRig;
  rigs: BattleRig[];
  host: ConquestSession;
  joiner: ConquestSession;
  mods: ModIdentity[];
  /** The folder the host's battle server loads the plugin and its match config (`server/gc-config.lua`) from. */
  pluginDir: string;
};

/** Where both games' Kyber logs stood at some point, as text lengths. */
export type LogMarks = { joinerMark: number; hostMark: number };

/** A ready battle: the history count before it, and where both Kyber logs stood before the host's level change. */
export type ReadyBattle = LogMarks & { historyBefore: number };

/** Throws when a game of the campaign's rigs exited or logged a crash. */
export function guardGames(campaign: Campaign): () => void {
  return () => checkGames(campaign.rigs);
}

/** True once gc-master recorded a result after `historyBefore` battles. */
export function battleOver(campaign: Campaign, historyBefore: number): boolean {
  const battle = campaign.joiner.getSnapshot().view?.battle;
  return battle?.kind === "ended" || (battle?.historyCount ?? 0) > historyBefore;
}

/** Waits for the planning phase, runs `beforeAttack` (shop buys), then attacks until a battle server is ready. */
export async function startBattle(campaign: Campaign, beforeAttack: () => Promise<void> = async () => {}): Promise<ReadyBattle> {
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
  await beforeAttack();
  const historyBefore = campaign.host.getSnapshot().view!.battle.historyCount;
  await attack(campaign.host, campaign.joiner, guard);
  const battleKind = () => campaign.joiner.getSnapshot().view?.battle.kind;
  await waitFor(() => battleKind() === "ready" || battleKind() === "failed", "battle server", 15 * MINUTE, guard);
  const battle = campaign.joiner.getSnapshot().view!.battle;
  if (battle.kind === "failed") throw new Error(`battle server failed: ${battle.kyberError ?? "no reason"}`);
  note(`battle ${historyBefore + 1} ready: ${battle.map} ${battle.mode} on ${battle.planet}`);
  return { historyBefore, ...marks };
}

/** Joins the ready battle from the joiner's game, launching through kyber_cli or reusing the persistent server. */
export async function joinBattle(campaign: Campaign, battle: ReadyBattle): Promise<void> {
  const guard = guardGames(campaign);
  const { joinerMark, hostMark } = battle;
  const ticket = await BattleJoinTicket.fetch(campaign.joiner.seat()!);
  if (ticket.isErr) throw ticket.error;
  const relaunched = await campaign.joinerRig.join(ticket.value.serverId, ticket.value.password, campaign.mods);
  if (relaunched) {
    const joining = joiningLine(ticket.value.serverId);
    await waitFor(() => campaign.joinerRig.logHasSince(joinerMark, joining, INGAME_LINE), "the joiner in the host's level", 10 * MINUTE, guard);
    await waitFor(() => campaign.hostRig.logHasSince(hostMark, HOST_JOINED_LINE), "the host to accept the joiner", MINUTE, guard);
  } else {
    await waitFor(
      () => campaign.hostRig.logHasSince(hostMark, HOST_LEVEL_LOADED_LINE) && campaign.joinerRig.logHasSince(joinerMark, INGAME_LINE),
      "both games in the reloaded battle level",
      10 * MINUTE,
      guard,
    );
  }
  // The client enforces the limits itself, so they must be there before the player picks a kit on the deploy screen.
  if (campaign.shopOff || !limitsExpected(campaign.mods)) {
    note("joiner is in the host's server; the shop is off for this campaign, so no limits are expected");
    return;
  }
  const ingameAt = Date.now();
  await waitFor(() => campaign.joinerRig.logHasSince(joinerMark, LIMITS_LINE), "the joiner's limits after loading in", LIMITS_WAIT_MS, guard);
  note(`joiner is in the host's server; its limits arrived ${Math.round((Date.now() - ingameAt) / 1000)} s after loading in`);
}

/** Waits for gc-master to record the battle's result, failing on a crash or a failed battle; returns the ended view. */
export async function waitForBattleEnd(campaign: Campaign, historyBefore: number): Promise<CampaignView> {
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

/** Waits until the host's server and connected joiner finish loading the idle-hold level after a battle. */
export async function waitForHold(campaign: Campaign, marks: LogMarks): Promise<void> {
  await waitFor(
    () => campaign.hostRig.logHasSince(marks.hostMark, HOST_LEVEL_LOADED_LINE) && campaign.joinerRig.logHasSince(marks.joinerMark, INGAME_LINE),
    "both games in the persistent idle hold",
    3 * MINUTE,
    guardGames(campaign),
  );
  note("both games are holding on the persistent server");
}

/** Leaves the battle to FrontEnd (mid-battle leave test) and waits for the joiner's game to load the menu again. */
export async function leaveToMenu(campaign: Campaign): Promise<void> {
  const mark = campaign.joinerRig.logText().length;
  await campaign.joinerRig.call("leave", {}, 2 * MINUTE);
  await waitFor(() => campaign.joinerRig.logHasSince(mark, MENU_LINE, INGAME_LINE), "the joiner's game back at the menu", 3 * MINUTE, guardGames(campaign));
  note("joiner's game is back at the menu");
}

/** Where both Kyber logs stand now. */
export function logMarks(campaign: Campaign): LogMarks {
  return { joinerMark: campaign.joinerRig.logText().length, hostMark: campaign.hostRig.logText().length };
}

/** Waits until the host's game, sent by gc-master's stop, left its battle server for the menu since `hostMark`. */
export async function waitForHostAtMenu(campaign: Campaign, hostMark: number): Promise<void> {
  await waitFor(() => campaign.hostRig.logHasSince(hostMark, HOST_STOPPED_LINE), "the host's game back at the menu", 3 * MINUTE, guardGames(campaign));
  note("host's game is back at the menu");
}

/** Keeps watching both games for `ms`, failing on a crash or an exit. */
export async function watchGames(campaign: Campaign, ms: number, label: string): Promise<void> {
  const start = Date.now();
  await waitFor(() => Date.now() - start > ms, label, ms + MINUTE, guardGames(campaign));
  checkGames(campaign.rigs);
}

/** Lets the joiner play for `IN_BATTLE_MS`, then fails if the battle already ended, since a mid-battle case needs it running. */
export async function playMidBattle(campaign: Campaign, { historyBefore }: ReadyBattle): Promise<void> {
  await watchGames(campaign, IN_BATTLE_MS, "the joiner to play");
  if (battleOver(campaign, historyBefore)) throw new Error("The battle ended before the mid-battle step; raise the battle's score limit");
}

/** How a live campaign is set up. */
export type CampaignOptions = {
  /** Id and name of the test galaxy, and the battle every world fights. */
  galaxy: { id: string; name: string; battle: TestBattle };
  /** The campaign's mods, as a host's collection syncs them. */
  mods: Array<{ name: string; version: string; fileSize: number }>;
  /** True when the joiner pre-parks a game on FrontEnd instead of booting on Battle #1. */
  joinerPark?: boolean;
  /** Settings over the shipped defaults (factions, bot options). */
  settings?: Record<string, unknown>;
  /** Client-side mods only the host has: its game is parked with them and they are kept for the battles it hosts. */
  hostOwnMods?: ModIdentity[];
  /** Variables each rig and its games inherit (plugin and Kyber test switches). */
  hostEnv?: Record<string, string>;
  joinerEnv?: Record<string, string>;
  /** Rigs already running and signed in (a later campaign of the same file); started here when absent. */
  rigs?: { hostRig: BattleRig; joinerRig: BattleRig };
  /** How the joiner's map reaches the host: Direct (default) or Epic's relays with an `eos:` code (rigs need EOS slots). */
  network?: "direct" | "eos";
  /** "coop" seats both PCs on the humans' side against gc-master's AI; default is a PvP campaign, one PC per side. */
  play?: "coop" | "pvp";
};

/** The Clone Wars matchup: the Republic against the Separatists. */
export const CLONE_WARS_FACTIONS = { a: "galactic-republic", b: "separatist-alliance" };
/**
 * GC_BATTLE_CLONE_WARS=1 plays every campaign as that matchup, its Death Star II battles moving to Kamino, with the
 * host's player on the Republic and the joiner's on the Separatists.
 */
const CLONE_WARS = process.env.GC_BATTLE_CLONE_WARS === "1";

/** Device ID slots of the two rigs when they use EOS; each is a separate EOS player on this Windows user. */
const EOS_SLOTS = { host: "rig-host", joiner: "rig-joiner" };

/** Starts the host and joiner rigs under `work` and signs both in; `eos` gives each its own EOS player. */
export async function startRigs(
  work: string,
  hostEnv: Record<string, string> = {},
  joinerEnv: Record<string, string> = {},
  eos = false,
): Promise<{ hostRig: BattleRig; joinerRig: BattleRig }> {
  const hostRig = await BattleRig.start("host", join(work, "host"), { env: hostEnv, ...(eos ? { eosSlot: EOS_SLOTS.host } : {}) });
  const joinerRig = await BattleRig.start("joiner", join(work, "joiner"), { env: joinerEnv, ...(eos ? { eosSlot: EOS_SLOTS.joiner } : {}) });
  note(`signed in: host ${await signIn(hostRig)}, joiner ${await signIn(joinerRig)}`);
  return { hostRig, joinerRig };
}

/**
 * Hosts a campaign on one rig (Direct, or over EOS), joins it from the other, starts it, and parks both games with its mods (games
 * already running from an earlier campaign are kept). `track` receives each rig, session, and gc-master to clean up.
 */
export async function openCampaign(options: CampaignOptions, track: { rigs: BattleRig[]; sessions: ConquestSession[]; started: (master: GcMaster) => void }): Promise<Campaign> {
  const work = mkdtempSync(join(tmpdir(), "gc-headless-battle-"));
  note(`work folder ${work}`);
  const eos = options.network === "eos";
  const coop = options.play === "coop";
  // Both rigs are one EA account, which the plugin cannot seat by roster, so it splits them by join order instead.
  // Co-op puts both on one side, which the roster gives them as it is.
  const hostEnv = CLONE_WARS && !coop ? { ...options.hostEnv, GC_SPLIT_HUMANS: "1" } : options.hostEnv;
  const { hostRig, joinerRig } = options.rigs ?? (await startRigs(work, hostEnv, options.joinerEnv, eos));
  for (const rig of [hostRig, joinerRig]) if (!track.rigs.includes(rig)) track.rigs.push(rig);

  // The host PC: battle shell, then gc-master as the app launches it for a Direct or EOS campaign.
  const shell = await hostRig.call<RigShell>("hostShell");
  const port = await freePort();
  const battle = CLONE_WARS && options.galaxy.battle.map === "Death Star II" ? { ...options.galaxy.battle, map: "Kamino" } : options.galaxy.battle;
  writeTestGalaxy(join(work, "galaxies"), options.galaxy.id, options.galaxy.name, battle);
  const settings = CampaignSettingsSchema.parse({
    ...shippedDefaults,
    name: "Headless battle",
    galaxyId: options.galaxy.id,
    // Bots fill each team to its cap; the shipped default has no bots, so idle humans never end a battle.
    botFillCapacity: true,
    mods: options.mods,
    ...options.settings,
    ...(CLONE_WARS ? { factions: CLONE_WARS_FACTIONS } : {}),
  });
  const draft = { ...settings, network: eos ? { mode: "eos" as const } : { mode: "direct" as const, port } };
  const config = HostLaunchConfigBuilder.instance.build({ draft, bootstrapToken: BOOTSTRAP, network: draft.network, play: options.play ?? "pvp" });
  const launch = { ...config, galaxies: { userDir: join(work, "galaxies") }, factions: { userDir: join(work, "factions") } };
  const master = await GcMaster.start(launch, {
    GC_SHELL_BATTLE_URL: shell.url,
    GC_SHELL_TOKEN: shell.token,
    GC_LOCAL_PLUGIN_DIR: shell.pluginDir,
  });
  track.started(master);
  const { matchID, certFingerprint, bindHost } = master.ready;
  if (!certFingerprint) throw new Error(`gc-master started without TLS: ${JSON.stringify(master.ready)}`);
  const masterPort = master.ready.port;
  const hostOrigin = await hostRig.call<string>("hostProxy", { bindHost, port: masterPort, fingerprint: certFingerprint });
  let joinCode: string;
  if (eos) {
    // The EOS relay to gc-master's loopback port, as the app opens it for EOS hosting.
    const peer = await hostRig.call<string>("eosHost", { port: masterPort }, 2 * MINUTE);
    joinCode = JoinCodes.instance.formatEos({ peer, matchID, fingerprint: certFingerprint });
    note(`gc-master on 127.0.0.1:${masterPort} behind EOS peer ${peer}, host map at ${hostOrigin}`);
  } else {
    joinCode = JoinCodes.instance.format({ publicAddress: `[::1]:${port}`, alternates: [`127.0.0.1:${port}`], matchID, fingerprint: certFingerprint });
    note(`gc-master on port ${port} (bind ${bindHost}), host map at ${hostOrigin}`);
  }

  const host = await openSeat(hostOrigin, matchID, "HostPC", joinCode);
  track.sessions.push(host);
  const { playerID, credentials } = host.seat()!;
  const claimed = await new OpaqueJsHostClaim().claimRemote(hostOrigin, HOST_PASSWORD, BOOTSTRAP, { matchID, playerID, credentials });
  if (claimed.isErr) throw new Error(claimed.error);
  await waitFor(() => host.getSnapshot().localPlayer?.isHost === true, "host flag", MINUTE);

  // The joiner PC: the join code through its own pinned proxy (over Epic's relays for an eos: code), as JoinFlow does.
  const resolved = await new CampaignTransport(new RigTlsProxyPort(joinerRig)).resolve(joinCode);
  if (resolved.isErr) throw new Error(`join code: ${resolved.error}`);
  const joiner = await openSeat(resolved.value.origin, resolved.value.matchID, "JoinPC", joinCode);
  track.sessions.push(joiner);
  note(`joiner reached the campaign through ${resolved.value.origin}`);

  // Co-op seats every join on the humans' side (A until the host moves it).
  if (!coop) {
    await host.commands.switchSide("a");
    await joiner.commands.switchSide("b");
  }
  await host.commands.start();
  await waitFor(() => host.getSnapshot().view?.phase === "planning", "planning", MINUTE);
  const mods = campaignMods(host.getSnapshot().view!);
  note(`campaign started (${settings.factions.a} vs ${settings.factions.b}); battle mods: ${mods.map((mod) => mod.name).join(", ") || "none"}`);
  // Both PCs have the campaign's mods (the rigs load them from this PC's mods folder). Report it as ModSyncHost does:
  // a side with no synced player cannot plan.
  const sync = { synced: settings.mods.length, total: settings.mods.length, status: "synced" as const };
  await host.commands.reportModSync(sync);
  await joiner.commands.reportModSync(sync);
  await waitFor(() => host.getSnapshot().view?.waitingFor.length === 0, "both sides' mods synced", MINUTE);

  // The host parks Battlefront on entering the map; joiners launch straight into Battle #1 via kyber_cli and stay on the persistent server.
  const hostMods = [...mods, ...(options.hostOwnMods ?? [])];
  if (options.hostOwnMods) await hostRig.call("ownMods", { mods: hostMods });
  const hostGame = hostRig.liveGames()[0] ?? (await hostRig.park(hostMods));
  const joinerGame = options.joinerPark ? (joinerRig.liveGames()[0] ?? (await joinerRig.park(mods))) : (joinerRig.liveGames()[0] ?? "none (joins through kyber_cli)");
  note(`parked games: host pid ${hostGame}, joiner pid ${joinerGame}`);
  const campaign = { hostRig, joinerRig, rigs: [hostRig, joinerRig], host, joiner, mods, pluginDir: shell.pluginDir, shopOff: settings.shopEnabled === false };
  checkGames(campaign.rigs);
  return campaign;
}
