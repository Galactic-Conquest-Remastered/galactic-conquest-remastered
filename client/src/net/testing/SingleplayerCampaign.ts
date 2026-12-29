// Driver for live singleplayer battle tests: a real gc-master whose own AI plays side B, one battle rig as the human's PC,
// a fast-forward to a chosen turn with Kyber off (battles settled by hand), then Kyber on for the live battle.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { CampaignSettingsSchema } from "@shared/game/settings.js";
import { HostLaunchConfigBuilder } from "../../app/HostLaunchConfigBuilder.js";
import type { ModIdentity } from "../../mods/types.js";
import { ConquestApi } from "../ConquestApi.js";
import { ConquestSession } from "../ConquestSession.js";
import type { Report } from "../wire/commands.js";
import type { CampaignView } from "../wire/view.js";
import type { BattleRig, RigShell } from "./BattleRig.js";
import { GcMaster } from "./GcMaster.js";
import { BOOTSTRAP, HOST_PASSWORD, MINUTE, campaignMods, checkGames, note, stepTowardEnemy, waitFor, writeTestGalaxy, type TestBattle } from "./LiveCampaign.js";
import { OpaqueJsHostClaim } from "./OpaqueJsHostClaim.js";

/** Who wins the battles the fast-forward settles by hand: by turns starting with the human, always the human, or always the AI. */
export type Winners = "alternate" | "human" | "ai";

/** How a live singleplayer campaign is set up. */
export type SingleplayerOptions = {
  /** Id and name of the test galaxy, and the battle every world fights. */
  galaxy: { id: string; name: string; battle: TestBattle };
  /** The campaign's mods, as a host's collection syncs them. */
  mods: Array<{ name: string; version: string; fileSize: number }>;
  /** Settings over the shipped defaults (factions, bot aim, AI income). */
  settings?: Record<string, unknown>;
};

/** A running singleplayer campaign: the human's PC, gc-master, and the human's map session. */
export type SingleplayerCampaign = {
  rig: BattleRig;
  master: GcMaster;
  human: ConquestSession;
  /** gc-master's launch config with Kyber on, which the campaign switches to for its live battles. */
  liveConfig: Record<string, unknown>;
  /** Set once the campaign is live: the battles' mods and the folder the battle server loads its match config from. */
  live?: { mods: ModIdentity[]; pluginDir: string };
};

/** A live battle ready on the host's game: the history count before it and where the host's Kyber log stood before it. */
export type LiveBattle = { historyBefore: number; hostMark: number; view: CampaignView };

/** The human's side; the AI plays the other. */
const HUMAN = "a";
/** The AI's side. */
const AI = "b";
/** A result settled by hand: no stats and no reinforcements used. */
const EMPTY_REPORT: Report = { durationSeconds: null, players: [], used: { a: {}, b: {} } };
/** Most battles the live step gives to the AI because they are fought in orbit, not on the configured ground battle. */
const MAX_SKIPPED_BATTLES = 3;
/** Most turns the live step attacks before it gives up on a battle. */
const MAX_ATTACK_TURNS = 12;

/** The human's current view; throws when the session has none. */
function viewOf(campaign: SingleplayerCampaign): CampaignView {
  const view = campaign.human.getSnapshot().view;
  if (!view) throw new Error("The human's session has no campaign view");
  return view;
}

/** Throws when the human's game exited or logged a crash. */
function guard(campaign: SingleplayerCampaign): () => void {
  return () => checkGames([campaign.rig]);
}

/**
 * Hosts a singleplayer campaign on gc-master with Kyber off, seats the human on side A as host, and starts it. `track`
 * receives the session and gc-master to clean up.
 */
export async function openSingleplayer(
  rig: BattleRig,
  options: SingleplayerOptions,
  track: { sessions: ConquestSession[]; started: (master: GcMaster) => void },
): Promise<SingleplayerCampaign> {
  const work = mkdtempSync(join(tmpdir(), "gc-singleplayer-"));
  note(`work folder ${work}`);
  writeTestGalaxy(join(work, "galaxies"), options.galaxy.id, options.galaxy.name, options.galaxy.battle);
  const draft = CampaignSettingsSchema.parse({
    ...shippedDefaults,
    name: "Headless singleplayer",
    galaxyId: options.galaxy.id,
    botFillCapacity: true,
    mods: options.mods,
    ...options.settings,
  });
  // As the app hosts singleplayer: no network argument, so gc-master binds plain loopback and the draft's network is unused.
  const config = HostLaunchConfigBuilder.instance.build({ draft: { ...draft, network: { mode: "eos" } }, bootstrapToken: BOOTSTRAP, play: "singleplayer" });
  const liveConfig = { ...config, galaxies: { userDir: join(work, "galaxies") }, factions: { userDir: join(work, "factions") } };
  // Kyber off: battles wait for the host to report a winner, which the fast-forward does.
  const master = await GcMaster.start({ ...liveConfig, kyber: { ...liveConfig.kyber, enabled: false } });
  track.started(master);

  const origin = master.origin;
  const joined = await ConquestApi.forOrigin(origin).join(master.ready.matchID, { name: "Human" });
  if (joined.isErr) throw new Error(`Human: ${joined.error.error.message}`);
  const claimed = await new OpaqueJsHostClaim().claimRemote(origin, HOST_PASSWORD, BOOTSTRAP, joined.value);
  if (claimed.isErr) throw new Error(claimed.error);
  const opened = await ConquestSession.open({ serverUrl: origin, ...joined.value, displayName: "Human", joinCode: master.ready.joinCode });
  const human = opened.unwrapOrElse((error) => {
    throw new Error(`Human: ${error}`);
  });
  track.sessions.push(human);
  await waitFor(() => human.getSnapshot().localPlayer?.isHost === true, "host flag", MINUTE);

  await human.commands.switchSide(HUMAN);
  await human.commands.start();
  await waitFor(() => human.getSnapshot().view?.phase === "planning", "planning", MINUTE);
  const total = draft.mods.length;
  await human.commands.reportModSync({ synced: total, total, status: "synced" });
  await waitFor(() => human.getSnapshot().view?.waitingFor.length === 0, "the human's mods synced", MINUTE);
  note(`singleplayer campaign started: ${draft.factions.a} (human) vs ${draft.factions.b} (AI income ${draft.aiIncomePercent}%, bot aim ${draft.botAim})`);
  return { rig, master, human, liveConfig };
}

/** Waits until the human's view satisfies `done`, failing when the campaign ended first. */
async function nextStep(campaign: SingleplayerCampaign, done: (view: CampaignView) => boolean, label: string): Promise<CampaignView> {
  await waitFor(
    () => {
      const view = campaign.human.getSnapshot().view;
      if (view?.phase === "gameover") throw new Error(`The campaign ended on turn ${view.turn}, before the live battle; pick an earlier turn or other winners`);
      return view !== undefined && view !== null && done(view);
    },
    label,
    2 * MINUTE,
  );
  return viewOf(campaign);
}

/**
 * Plays the campaign with Kyber off until planning on turn `turn`: the human ends each turn without moving, gc-master's
 * AI plays its side, and each battle is settled by hand with `winners` and no reinforcements used.
 */
export async function fastForward(campaign: SingleplayerCampaign, turn: number, winners: Winners): Promise<void> {
  let settled = 0;
  for (let step = 0; step < turn * 4 + 20; step++) {
    const view = viewOf(campaign);
    if (view.phase === "planning" && view.turn >= turn) {
      const worlds = (side: "a" | "b") => view.planets.filter((planet) => planet.owner === side).length;
      note(`fast-forwarded to turn ${view.turn} after ${settled} battle(s) settled by hand; worlds human ${worlds(HUMAN)}, AI ${worlds(AI)}`);
      return;
    }
    if (view.phase === "battle") {
      const winner = winners === "human" ? HUMAN : winners === "ai" ? AI : settled % 2 === 0 ? HUMAN : AI;
      const reported = await campaign.human.commands.reportBattle(winner, EMPTY_REPORT);
      if (reported.isErr) throw new Error(`Could not settle the turn-${view.turn} battle: ${JSON.stringify(reported.error)}`);
      settled += 1;
      const history = view.battle.historyCount;
      await nextStep(campaign, (next) => next.phase === "planning" && next.battle.historyCount > history, `the turn-${view.turn} battle to settle`);
      continue;
    }
    const confirmed = await campaign.human.commands.confirmTurn();
    if (confirmed.isErr) throw new Error(`Could not end turn ${view.turn}: ${JSON.stringify(confirmed.error)}`);
    await nextStep(campaign, (next) => next.phase === "battle" || (next.phase === "planning" && next.turn > view.turn), `turn ${view.turn} to resolve`);
  }
  throw new Error(`The fast-forward did not reach turn ${turn}`);
}

/**
 * Restarts gc-master on the same save with Kyber on and the rig's battle shell, reopens the human's seat on it (into
 * `track`), and parks the human's game with the campaign's mods.
 */
export async function goLive(campaign: SingleplayerCampaign, track: { sessions: ConquestSession[] }): Promise<void> {
  const shell = await campaign.rig.call<RigShell>("hostShell");
  const seat = campaign.human.seat();
  campaign.human.dispose();
  await campaign.master.restartWith(campaign.liveConfig, {
    GC_SHELL_BATTLE_URL: shell.url,
    GC_SHELL_TOKEN: shell.token,
    GC_LOCAL_PLUGIN_DIR: shell.pluginDir,
  });
  const reopened = await ConquestSession.open({ serverUrl: seat.origin, ...seat, displayName: "Human" });
  campaign.human = reopened.unwrapOrElse((error) => {
    throw new Error(`Human after the restart: ${error}`);
  });
  track.sessions.push(campaign.human);
  await waitFor(() => campaign.human.getSnapshot().view?.phase === "planning", "the human's view on gc-master with Kyber on", MINUTE);
  const mods = campaignMods(viewOf(campaign));
  const game = campaign.rig.liveGames()[0] ?? (await campaign.rig.park(mods));
  note(`gc-master restarted with Kyber on; parked game pid ${game}; battle mods: ${mods.map((mod) => mod.name).join(", ") || "none"}`);
  campaign.live = { mods, pluginDir: shell.pluginDir };
  checkGames([campaign.rig]);
}

/** The human's (side A) ship move one lane toward the nearest AI world no AI ship guards, or null when none can reach one. */
export function humanMove(view: CampaignView): { ship: string; from: string; to: string; hops: number } | null {
  const moves = view.fleets[HUMAN].ships
    .filter((ship) => !ship.destroyed && ship.planet)
    .map((ship) => ({ ship: ship.id, from: ship.planet!, step: stepTowardEnemy(view, ship.planet!, AI) }))
    .flatMap(({ ship, from, step }) => (step ? [{ ship, from, to: step.next, hops: step.hops }] : []))
    .sort((left, right) => left.hops - right.hops);
  return moves[0] ?? null;
}

/** True when the view's battle is a ground battle: on the test galaxy every world fights the configured map and mode
 * on the ground (the view names it by level, `Levels/MP/DeathStar02_01/DeathStar02_01 PlanetaryBattles`), and only a
 * fight over a planet's orbit plays something else. */
function isGroundBattle(view: CampaignView): boolean {
  return view.battle.stage === "ground";
}

/**
 * Attacks with the human's ship one lane per turn until a ground battle server is ready, which on the test galaxy is
 * `battle`'s map and mode (the AI may attack first). An orbit battle is surrendered to the AI and the attack goes on.
 */
export async function startLiveBattle(campaign: SingleplayerCampaign, battle: TestBattle): Promise<LiveBattle> {
  let skipped = 0;
  for (let turn = 0; turn < MAX_ATTACK_TURNS; turn++) {
    const hostMark = campaign.rig.logText().length;
    const view = viewOf(campaign);
    if (view.phase === "planning") {
      const move = humanMove(view);
      if (move) {
        note(`turn ${view.turn}: human ship ${move.ship} ${move.from} -> ${move.to} (${move.hops} lane(s) from the AI)`);
        await campaign.human.commands.setOrder(move.ship, move.to);
      } else {
        note(`turn ${view.turn}: no human ship can reach an unguarded AI world; ending the turn for the AI to attack`);
      }
      await campaign.human.commands.confirmTurn();
      await nextStep(campaign, (next) => next.phase === "battle" || (next.phase === "planning" && next.turn > view.turn), `turn ${view.turn} to resolve`);
    }
    if (viewOf(campaign).phase !== "battle") continue;
    const historyBefore = viewOf(campaign).battle.historyCount;
    const kind = () => viewOf(campaign).battle.kind;
    await waitFor(() => kind() === "ready" || kind() === "failed", "battle server", 15 * MINUTE, guard(campaign));
    const ready = viewOf(campaign);
    if (ready.battle.kind === "failed") throw new Error(`battle server failed: ${ready.battle.kyberError ?? "no reason"}`);
    note(`battle ${historyBefore + 1} ready: ${ready.battle.map} ${ready.battle.mode} on ${ready.battle.planet}`);
    if (isGroundBattle(ready)) return { historyBefore, hostMark, view: ready };
    if (++skipped > MAX_SKIPPED_BATTLES) throw new Error(`${skipped} battles in a row were fought in orbit, not on the ground`);
    note(`an orbit battle, not ${battle.map} ${battle.gamemode}; surrendering it to the AI`);
    const surrendered = await campaign.human.commands.surrender();
    if (surrendered.isErr) throw new Error(`Could not surrender the battle: ${JSON.stringify(surrendered.error)}`);
    await nextStep(campaign, (next) => next.phase === "planning" && next.battle.historyCount > historyBefore, "the surrendered battle to end");
  }
  throw new Error(`No ${battle.map} ${battle.gamemode} battle started within ${MAX_ATTACK_TURNS} turns`);
}

/** Waits for gc-master to record the live battle's result, failing on a crash or a failed battle. */
export async function waitForLiveEnd(campaign: SingleplayerCampaign, { historyBefore }: LiveBattle): Promise<CampaignView> {
  const started = Date.now();
  let lastMinute = 0;
  await waitFor(
    () => {
      const battle = campaign.human.getSnapshot().view?.battle;
      return battle?.kind === "ended" || (battle?.historyCount ?? 0) > historyBefore;
    },
    "the battle to end",
    40 * MINUTE,
    () => {
      checkGames([campaign.rig]);
      const battle = campaign.human.getSnapshot().view?.battle;
      if (battle?.kind === "failed") throw new Error(`battle failed: ${battle.kyberError ?? "no reason"}`);
      const minute = Math.floor((Date.now() - started) / MINUTE);
      if (minute > lastMinute) {
        lastMinute = minute;
        note(`battle running ${minute} min, view ${battle?.kind}`);
      }
    },
  );
  const ended = viewOf(campaign);
  note(`battle ended: winner ${ended.battle.winner ?? "none"}, phase ${ended.phase}`);
  return ended;
}
