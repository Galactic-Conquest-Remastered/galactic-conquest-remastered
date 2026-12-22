// @vitest-environment node
// Live, headless two-PC battles: a real gc-master hosted over Direct, two rigs running the shell's real code and their
// own Battlefront with our Kyber.dll and plugin, and one campaign whose battles cover back-to-back battles with both
// games going to the menu after each, leaving mid-battle, a joiner's spawn after it wrote in campaign chat, and going
// silent so the host times it out. Opt
// in with GC_LIVE_BATTLE=1 (`npm run test:battle`, `npm run test:battle -- -t "<case name>"` for one case); set
// GC_BATTLE_ROUNDS for more back-to-back battles (default 2), GC_MENU_WAIT_ROUNDS (say "5,12,18") for the battles
// after which both games wait GC_MENU_WAIT_SECONDS (default 240) at the menu. GC_BATTLE_MODS=bfplus plays a Battlefront+
// campaign instead of IOI: the shop is off there, so the joiner must get no limits.
// GC_LEVEL_CHURN=<n> runs only a crash repro instead: one battle whose map the host
// reloads n times with the joiner in it (switches such as GC_KITLIM=0 reach both games through the environment); with
// GC_CHURN_AFTER_ROUND_END=1 each reload waits for the round to end and then GC_CHURN_EOR_SECONDS (default 5) on the
// end-of-round screen; GC_CHURN_RELOAD_ON_GAME_END=1 instead reloads the map as soon as the server logs its game ended
// (as stock Kyber loads the next rotation map) and waits GC_CHURN_EOR_SECONDS there. It
// needs EA sign-in and two games on this PC. GC_JOINER_RELAUNCH=1 leaves the joiner without a parked game, so it joins
// through kyber_cli. GC_BATTLE_EDGES=1 runs the edge cases instead of the regular ones: a late join, a leave and rejoin,
// the host's server stopping before the joiner leaves, a leave while loading, sitting a battle out and a crashed joiner
// rejoining.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  HOST_LEFT_LINE,
  HOST_LEVEL_LOADED_LINE,
  HOST_STOPPED_LINE,
  INGAME_LINE,
  BFPLUS_MODS,
  IOI_MODS,
  limitsExpected,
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
  waitForHold,
  watchGames,
  type Campaign,
  type ReadyBattle,
} from "./testing/LiveCampaign.js";

/** The campaign's mods: IOI, or Battlefront+ with GC_BATTLE_MODS=bfplus (its shop is off, so no limits reach the joiner). */
const CAMPAIGN_MODS = process.env.GC_BATTLE_MODS === "bfplus" ? BFPLUS_MODS : IOI_MODS;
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
/** The joiner's Kyber log text when it game loads a level's end-of-round screen. */
const EOR_LINE = "/EOR (";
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
  note(`killed the joiner's game (pid ${killed.join(", ") || "none"})`);
  return killed;
}

/** Sends the joiner's leave while at the menu or idle; a running game must stay up. */
async function leaveWhileOut(campaign: Campaign): Promise<void> {
  const hadGame = campaign.joinerRig.liveGames().length > 0;
  await campaign.joinerRig.call("leave", {}, 2 * MINUTE);
  if (hadGame) expect(campaign.joinerRig.liveGames().length, "the joiner's game is still running").toBeGreaterThan(0);
}

/** True when the joiner pre-parks a game on FrontEnd (only used when explicitly testing FrontEnd boot). */
const JOINER_PARK = process.env.GC_JOINER_PARK === "1";

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

// The cases share one campaign and run in order; the silent-joiner case kills the joiner's game, so it stays last.
describe.skipIf(!enabled)("Headless two-PC battles over Direct (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  let master: GcMaster | undefined;
  let campaign: Campaign | undefined;

  beforeAll(async () => {
    campaign = await openCampaign(
      { galaxy: BLAST_GALAXY, mods: CAMPAIGN_MODS, joinerPark: JOINER_PARK, hostEnv: { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT } },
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

  it.skipIf(EDGES || LEVEL_CHURN > 0)("plays battles back to back on one persistent server", { timeout: (25 * BACK_TO_BACK_ROUNDS + 10) * MINUTE + MENU_WAIT_ROUNDS.size * MENU_WAIT_MS }, async () => {
    const run = live();
    let hostPid: number | undefined;
    let joinerPid: number | undefined;
    for (let round = 1; round <= BACK_TO_BACK_ROUNDS; round++) {
      const battle = await startBattle(run);
      await joinBattle(run, battle);
      if (hostPid === undefined) {
        hostPid = run.hostRig.liveGames()[0];
        joinerPid = run.joinerRig.liveGames()[0];
      } else {
        expect(run.hostRig.liveGames(), `host kept same game pid in battle ${round}`).toEqual([hostPid]);
        expect(run.joinerRig.liveGames(), `joiner kept same game pid in battle ${round}`).toEqual([joinerPid]);
      }
      const joined = logMarks(run);
      const ended = await waitForBattleEnd(run, battle.historyBefore);
      // The battle is over: host moves the persistent server into idle hold and the connected joiner follows.
      await waitForHold(run, joined);
      await watchGames(run, SETTLE_MS, "games to settle in the idle hold");
      expect(ended.battle.historyCount, `battle ${round} recorded`).toBeGreaterThan(battle.historyBefore);
      // A remote player sees the campaign's limits only when these lines reach their client, in every battle it plays.
      expect(run.joinerRig.logHasSince(battle.joinerMark, LIMITS_LINE), `the joiner's client got its limits in battle ${round}`).toBe(limitsExpected(run.mods));
      note(`battle ${round}: both games survived the battle and the persistent idle hold`);
      if (MENU_WAIT_ROUNDS.has(round)) await watchGames(run, MENU_WAIT_MS, `a long wait in idle hold after battle ${round}`);
    }
  });

  it.skipIf(EDGES || LEVEL_CHURN > 0)("leaves mid-battle, and the host plays the battle on to its end", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const joined = logMarks(run);
    await playMidBattle(run, battle);
    const leftAt = Date.now();
    const leaveMark = run.hostRig.logText().length;
    await leaveToMenu(run);
    await waitFor(() => run.hostRig.logHasSince(leaveMark, HOST_LEFT_LINE), "the host to drop the joiner", 2 * MINUTE, guardGames(run));
    note(`host dropped the joiner ${Math.round((Date.now() - leftAt) / 1000)} s after its leave`);
    const ended = await waitForBattleEnd(run, battle.historyBefore);
    await waitFor(() => run.hostRig.logHasSince(joined.hostMark, HOST_LEVEL_LOADED_LINE), "the host's server in idle hold", 3 * MINUTE, guardGames(run));
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
    expect(ended.battle.historyCount).toBeGreaterThan(battle.historyBefore);
  });

  it.skipIf(EDGES || LEVEL_CHURN > 0)("survives the joiner's spawn after the joiner wrote in campaign chat", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    // The 2026-12-20 host crash (0x1454DF76F): the host's plugin replayed campaign chat to the joiner's client over admin
    // chat at its first spawn. One line before the battle is replayed at that spawn; one during it is shown live.
    expect(run.joiner.say("all", "hello from the joiner before the battle"), "the joiner's chat line was sent").toBe(true);
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    // Marked now: a short battle can end while the waits below run.
    const joined = logMarks(run);
    const name = joinedName(run, battle.hostMark);
    // Both games spawn when the round starts: the host's own player and the joiner, who share one account name.
    await waitFor(() => humanSpawns(run, battle.hostMark, name) >= 2, "the host's player and the joiner to spawn", 6 * MINUTE, guardGames(run));
    // Sent at once: the test's Blast battle can end about a minute after the spawns.
    expect(run.joiner.say("all", "hello from the joiner during the battle"), "the joiner's live chat line was sent").toBe(true);
    await watchGames(run, SETTLE_MS, "both games after the joiner's spawn and a live campaign chat line");
    const ended = await waitForBattleEnd(run, battle.historyBefore);
    await waitForHold(run, joined);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
    expect(ended.battle.historyCount).toBeGreaterThan(battle.historyBefore);
  });

  /** The account name the host's server logged for the joiner since `hostMark`. */
  function joinedName(run: Campaign, hostMark: number): string {
    const match = /\[Server\] (.+?) \(\d+\) has authenticated and joined the server/.exec(run.hostRig.logText().slice(hostMark));
    if (!match) throw new Error("The host logged no joiner");
    return match[1];
  }

  /** How many spawns the host's plugin logged since `hostMark` for players named `name`. */
  function humanSpawns(run: Campaign, hostMark: number, name: string): number {
    return run.hostRig.logText().slice(hostMark).split("\n").filter((line) => line.includes(`GC_KIT `) && line.includes(` player=${name} kit=`)).length;
  }

  // Edge cases (GC_BATTLE_EDGES=1). They share the campaign and run in order; the crashed-joiner case leaves a game the
  // join relaunched, so it comes last.

  /** Ends a battle the joiner played: both games move into the persistent idle hold. */
  async function finishJoined(run: Campaign, battle: ReadyBattle, joined: { hostMark: number; joinerMark: number }): Promise<void> {
    await waitForBattleEnd(run, battle.historyBefore);
    await waitForHold(run, joined);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  }

  it.runIf(EDGES)("joins a battle that has been running for a minute", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await watchGames(run, LATE_JOIN_MS, "the late joiner's wait");
    expectRunning(run, battle, "the late join");
    await joinBattle(run, battle);
    await finishJoined(run, battle, logMarks(run));
  });

  it.runIf(EDGES)("leaves mid-battle and rejoins the same battle", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await playMidBattle(run, battle);
    await leaveToMenu(run);
    expectRunning(run, battle, "the rejoin");
    const again = rejoinable(run, battle);
    await joinBattle(run, again);
    note("joiner rejoined the battle it left");
    await finishJoined(run, again, logMarks(run));
  });

  it.runIf(EDGES)("survives the host's server stopping before the joiner leaves", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const joinerMark = run.joinerRig.logText().length;
    await waitForBattleEnd(run, battle.historyBefore);
    await run.joinerRig.call("leave", {}, 2 * MINUTE);
    await waitFor(() => run.joinerRig.logHasSince(joinerMark, MENU_LINE, INGAME_LINE), "the joiner's game back at the menu", 3 * MINUTE, guardGames(run));
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  });

  it.runIf(EDGES)("leaves while the battle's level is still loading", { timeout: 40 * MINUTE }, async () => {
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
    await waitFor(() => run.hostRig.logHasSince(battle.hostMark, HOST_LEVEL_LOADED_LINE), "the host's server in idle hold", 3 * MINUTE, guardGames(run));
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  });

  it.runIf(EDGES)("sits a battle out at the menu", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    const ticket = await BattleJoinTicket.fetch(run.joiner.seat()!);
    if (ticket.isErr) throw ticket.error;
    await waitForBattleEnd(run, battle.historyBefore);
    await leaveWhileOut(run);
    await waitFor(() => run.hostRig.logHasSince(battle.hostMark, HOST_LEVEL_LOADED_LINE), "the host's server in idle hold", 3 * MINUTE, guardGames(run));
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
    await finishJoined(run, again, logMarks(run));
  });

  it.skipIf(EDGES || LEVEL_CHURN > 0)("times out a joiner whose game stops answering, and the host plays the battle on to its end", { timeout: 40 * MINUTE }, async () => {
    const run = live();
    const battle = await startBattle(run);
    const { historyBefore, hostMark } = battle;
    await joinBattle(run, battle);
    // The drop is looked for after the joiner is in.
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
