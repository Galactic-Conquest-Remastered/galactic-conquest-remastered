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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  BFPLUS_MODS,
  HOST_LEFT_LINE,
  HOST_STOPPED_LINE,
  INGAME_LINE,
  IOI_MODS,
  LIMITS_LINE,
  MENU_LINE,
  MINUTE,
  SETTLE_MS,
  battleOver,
  checkGames,
  guardGames,
  joinBattle,
  joiningLine,
  leaveToMenu,
  logMarks,
  note,
  openCampaign,
  playMidBattle,
  startBattle,
  waitFor,
  waitForBattleEnd,
  waitForHostAtMenu,
  watchGames,
  type Campaign,
  type LogMarks,
  type ReadyBattle,
} from "./testing/LiveCampaign.js";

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
/** Longest wait for the host to drop a joiner that went silent; the engine's own timeout is not checked here. */
const HOST_TIMEOUT_WAIT_MS = 10 * MINUTE;
/** How many battles the back-to-back case plays, from GC_BATTLE_ROUNDS (default 2). */
const BACK_TO_BACK_ROUNDS = Math.max(2, Number(process.env.GC_BATTLE_ROUNDS) || 2);
/** The back-to-back battles after which both games wait long at the menu, from GC_MENU_WAIT_ROUNDS (say "5,12,18"). */
const MENU_WAIT_ROUNDS = new Set((process.env.GC_MENU_WAIT_ROUNDS ?? "").split(",").map(Number).filter((round) => round > 0));
/** How long those waits are, from GC_MENU_WAIT_SECONDS (default 240). */
const MENU_WAIT_MS = 1000 * (Number(process.env.GC_MENU_WAIT_SECONDS) || 240);

/** Blast's kill target for the test battle (stock 100), set through the plugin's GC_BLAST_SCORE_LIMIT switch on the host's game; the crash repro keeps its battle from ending. */
const BLAST_SCORE_LIMIT = LEVEL_CHURN === 0 ? (EDGES ? "30" : "10") : CHURN_AFTER_ROUND_END ? "3" : "1000";

/** The test galaxy: the classic galaxy with every world fought as Blast on Death Star II. */
const BLAST_GALAXY = { id: "headless-blast", name: "Headless Blast", battle: { map: "Death Star II", gamemode: "Blast" } };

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
    campaign = await openCampaign(
      { galaxy: BLAST_GALAXY, mods: CAMPAIGN_MODS, menuLess: MENU_LESS, joinerRelaunch: JOINER_RELAUNCH, hostEnv: { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT } },
      { rigs, sessions, started: (started) => (master = started) },
    );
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
