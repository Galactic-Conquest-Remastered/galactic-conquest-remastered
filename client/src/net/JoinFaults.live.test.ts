// @vitest-environment node
// Live, headless join recovery over Direct: when a running joiner game hangs between battles, the next battle join
// detects the dead module RPC and relaunches Battlefront through kyber_cli to rejoin the persistent server. Opt in
// with GC_LIVE_BATTLE=1 (`npm run test:faults`); it needs EA sign-in, IOI in the mods folder, and two games on this PC.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  MINUTE,
  SETTLE_MS,
  guardGames,
  joinBattle,
  logMarks,
  note,
  openCampaign,
  playMidBattle,
  startBattle,
  startRigs,
  waitFor,
  waitForBattleEnd,
  waitForHold,
  watchGames,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** A Blast world, so a short kill target ends each battle. */
const GALAXY = { id: "headless-faults", name: "Headless faults", battle: { map: "Death Star II", gamemode: "Blast" } };
/** Blast's kill target for the host's game. */
const HOST_ENV = { GC_BLAST_SCORE_LIMIT: "10" };

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

/** Rigs, sessions and masters one case started, stopped after it. */
type Tracked = { rigs: BattleRig[]; sessions: ConquestSession[]; masters: GcMaster[] };

/** Opens a fresh campaign on new rigs whose joiner's games get `joinerEnv`. */
async function openFaultCampaign(track: Tracked, prefix: string, joinerEnv: Record<string, string>): Promise<Campaign> {
  const rigs = await startRigs(mkdtempSync(join(tmpdir(), prefix)), HOST_ENV, joinerEnv);
  track.rigs.push(rigs.hostRig, rigs.joinerRig);
  return openCampaign({ galaxy: GALAXY, mods: IOI_MODS, rigs }, { rigs: track.rigs, sessions: track.sessions, started: (master) => track.masters.push(master) });
}

/** Lets the battle run to its end and both games enter the persistent idle hold. */
async function finishBattle(run: Campaign, historyBefore: number, joined: { hostMark: number; joinerMark: number }): Promise<void> {
  await waitForBattleEnd(run, historyBefore);
  await waitForHold(run, joined);
  await watchGames(run, SETTLE_MS, "games to settle after the battle");
}

/** Stops everything a case started. */
async function stopTracked(track: Tracked): Promise<void> {
  for (const session of track.sessions) session.dispose();
  for (const master of track.masters) await master.stop();
  await Promise.all(track.rigs.map((rig) => rig.stop()));
}

describe.skipIf(!enabled)("Join faults in live battles over Direct", () => {
  describe("a hung running game", () => {
    const track: Tracked = { rigs: [], sessions: [], masters: [] };
    let run: Campaign | undefined;

    beforeAll(async () => {
      run = await openFaultCampaign(track, "gc-faults-hung-", {});
    }, 15 * MINUTE);

    afterAll(async () => stopTracked(track));

    it("relaunches Battlefront for the next battle when the previous game stops responding", { timeout: 45 * MINUTE }, async () => {
      if (!run) throw new Error("The campaign did not open");
      const first = await startBattle(run);
      await joinBattle(run, first);
      const joined = logMarks(run);
      await finishBattle(run, first.historyBefore, joined);

      const stuck = run.joinerRig.liveGames()[0];
      if (stuck === undefined) throw new Error("The joiner has no running game after battle 1");
      run.joinerRig.freezeGame(stuck);
      note(`froze the joiner's running game ${stuck}`);

      const second = await startBattle(run);
      await joinBattle(run, second);
      const relaunched = run.joinerRig.liveGames().filter((pid) => pid !== stuck);
      expect(relaunched.length, "the app relaunched Battlefront for the next battle").toBe(1);
      await finishBattle(run, second.historyBefore, logMarks(run));
    });
  });

  describe("a crashed host game", () => {
    const track: Tracked = { rigs: [], sessions: [], masters: [] };
    let run: Campaign | undefined;
    let restartedServerId: string | undefined;

    beforeAll(async () => {
      run = await openFaultCampaign(track, "gc-faults-host-", {});
    }, 15 * MINUTE);

    afterAll(async () => stopTracked(track));

    it("restarts the battle server when the host closes Battlefront mid-battle and lets the joiner rejoin", { timeout: 45 * MINUTE }, async () => {
      if (!run) throw new Error("The campaign did not open");
      const liveRun = run;
      const first = await startBattle(liveRun);
      await joinBattle(liveRun, first);
      await playMidBattle(liveRun, first);

      const oldTicket = await BattleJoinTicket.fetch(liveRun.joiner.seat()!);
      if (oldTicket.isErr) throw oldTicket.error;
      const oldHostPid = liveRun.hostRig.liveGames()[0];
      if (oldHostPid === undefined) throw new Error("The host has no running game during battle 1");

      // Simulate the host closing/crashing Battlefront mid-battle.
      liveRun.hostRig.endGame(oldHostPid);
      note(`killed the host's battle 1 game ${oldHostPid} (server ${oldTicket.value.serverId})`);

      // Host triggers Rejoin -> retryBattleServer() cold-boots Battlefront and starts a new server.
      const restartMarks = logMarks(liveRun);
      const retryResult = await liveRun.host.commands.retryBattleServer();
      expect(retryResult.isOk, "retryBattleServer accepted by master").toBe(true);

      const guard = guardGames(liveRun);
      const battleKind = () => liveRun.joiner.getSnapshot().view?.battle.kind;
      await waitFor(() => battleKind() === "ready" || battleKind() === "failed", "restarted battle server", 15 * MINUTE, guard);
      const restartedBattle = liveRun.joiner.getSnapshot().view!.battle;
      if (restartedBattle.kind === "failed") throw new Error(`restarted battle failed: ${restartedBattle.kyberError ?? "no reason"}`);

      const newTicket = await BattleJoinTicket.fetch(liveRun.joiner.seat()!);
      if (newTicket.isErr) throw newTicket.error;
      restartedServerId = newTicket.value.serverId;
      expect(restartedServerId, "restarting creates a new Kyber server id").not.toBe(oldTicket.value.serverId);

      const newHostPid = liveRun.hostRig.liveGames()[0];
      expect(newHostPid, "host launched a new Battlefront process").toBeDefined();
      expect(newHostPid).not.toBe(oldHostPid);
      note(`host restarted into ${restartedServerId} (pid ${newHostPid}); joiner rejoining`);

      await joinBattle(liveRun, { historyBefore: first.historyBefore, ...restartMarks });
      await finishBattle(liveRun, first.historyBefore, logMarks(liveRun));
    });

    it("starts a fresh persistent server for the next battle when the host closes Battlefront while holding", { timeout: 45 * MINUTE }, async () => {
      if (!run) throw new Error("The campaign did not open");
      const heldHostPid = run.hostRig.liveGames()[0];
      if (heldHostPid === undefined) throw new Error("The host has no running game in idle hold");
      run.hostRig.endGame(heldHostPid);
      note(`killed the host's held game ${heldHostPid} between battles`);

      const second = await startBattle(run);
      const secondTicket = await BattleJoinTicket.fetch(run.joiner.seat()!);
      if (secondTicket.isErr) throw secondTicket.error;
      expect(secondTicket.value.serverId, "battle 2 started a fresh Kyber server").not.toBe(restartedServerId);
      expect(run.hostRig.liveGames()[0], "host cold-booted a new Battlefront process").not.toBe(heldHostPid);

      await joinBattle(run, second);
      await finishBattle(run, second.historyBefore, logMarks(run));
    });
  });
});
