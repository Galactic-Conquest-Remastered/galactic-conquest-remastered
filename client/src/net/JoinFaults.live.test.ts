// @vitest-environment node
// Live, headless two-PC join faults over Direct: a server lookup that fails in the joiner's game (Kyber switch
// GC_FAULT_LOOKUP_FAILS) must be sent again by the app until the joiner gets in, and a parked game that hangs must fail
// the join with an error instead of waiting forever, after which a join with the hung game closed relaunches Battlefront
// and gets in. Each case has its own rigs, as the lookup switch would also fail the relaunched game's first lookup. Opt in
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
  joinBattle,
  leaveToMenu,
  note,
  openCampaign,
  startBattle,
  startRigs,
  waitForBattleEnd,
  waitForHostAtMenu,
  watchGames,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** A Blast world, so a short kill target ends each battle. */
const GALAXY = { id: "headless-faults", name: "Headless faults", battle: { map: "Death Star II", gamemode: "Blast" } };
/** Blast's kill target for the host's game. */
const HOST_ENV = { GC_BLAST_SCORE_LIMIT: "10" };
/** The Kyber line each failed lookup logs, and the game's own line for a server it could not find. */
const FAULT_LINE = "[GCFault] failing server lookup";
const NOT_FOUND = (serverId: string): string => `[Client] Server ${serverId} not found`;
/** Longest a join into a hung game may take to fail: the app's gRPC call to the game gives up after 5 s. */
const HUNG_JOIN_LIMIT_MS = 2 * MINUTE;

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

/** Rigs, sessions and masters one case started, stopped after it. */
type Tracked = { rigs: BattleRig[]; sessions: ConquestSession[]; masters: GcMaster[] };

/** Opens a fresh campaign on new rigs whose joiner's games get `joinerEnv`. */
async function openFaultCampaign(track: Tracked, prefix: string, joinerEnv: Record<string, string>): Promise<Campaign> {
  const rigs = await startRigs(mkdtempSync(join(tmpdir(), prefix)), HOST_ENV, joinerEnv);
  track.rigs.push(rigs.hostRig, rigs.joinerRig);
  return openCampaign({ galaxy: GALAXY, mods: IOI_MODS, rigs }, { rigs: track.rigs, sessions: track.sessions, started: (master) => track.masters.push(master) });
}

/** Lets the battle run to its end and both games return to the menu. */
async function finishBattle(run: Campaign, historyBefore: number, hostMark: number): Promise<void> {
  await waitForBattleEnd(run, historyBefore);
  await leaveToMenu(run);
  await waitForHostAtMenu(run, hostMark);
  await watchGames(run, SETTLE_MS, "games to settle after the battle");
}

/** Stops everything a case started. */
async function stopTracked(track: Tracked): Promise<void> {
  for (const session of track.sessions) session.dispose();
  for (const master of track.masters) await master.stop();
  await Promise.all(track.rigs.map((rig) => rig.stop()));
}

describe.skipIf(!enabled)("Join faults in live battles over Direct", () => {
  describe("a failed server lookup", () => {
    const track: Tracked = { rigs: [], sessions: [], masters: [] };
    let run: Campaign | undefined;

    beforeAll(async () => {
      run = await openFaultCampaign(track, "gc-faults-lookup-", { GC_FAULT_LOOKUP_FAILS: "1" });
    }, 15 * MINUTE);

    afterAll(async () => stopTracked(track));

    it("is sent again by the app and the joiner gets in", { timeout: 45 * MINUTE }, async () => {
      if (!run) throw new Error("The campaign did not open");
      const battle = await startBattle(run);
      await joinBattle(run, battle);
      const text = run.joinerRig.logText().slice(battle.joinerMark);
      const fault = text.indexOf(FAULT_LINE);
      expect(fault, "the joiner's game failed its first server lookup").toBeGreaterThanOrEqual(0);
      const missing = /\[Client\] Server (\S+) not found/.exec(text.slice(fault));
      expect(missing, "the game logged the failed lookup as a missing server").not.toBeNull();
      const serverId = missing![1];
      const retried = text.indexOf(`[Client] Joining server ${serverId}`, fault + text.slice(fault).indexOf(NOT_FOUND(serverId)));
      expect(retried, "the app sent the join again after the failed lookup").toBeGreaterThan(fault);
      note(`the joiner's first lookup of ${serverId} failed and the app's next attempt joined`);
      await finishBattle(run, battle.historyBefore, battle.hostMark);
    });
  });

  describe("a hung parked game", () => {
    const track: Tracked = { rigs: [], sessions: [], masters: [] };
    let run: Campaign | undefined;

    beforeAll(async () => {
      run = await openFaultCampaign(track, "gc-faults-hung-", {});
    }, 15 * MINUTE);

    afterAll(async () => stopTracked(track));

    it("fails the join with an error, and a join after it is closed relaunches Battlefront", { timeout: 45 * MINUTE }, async () => {
      if (!run) throw new Error("The campaign did not open");
      const battle = await startBattle(run);
      const parked = run.joinerRig.liveGames()[0];
      if (parked === undefined) throw new Error("The joiner has no parked game");
      run.joinerRig.freezeGame(parked);
      note(`froze the joiner's parked game ${parked}`);
      const ticket = await BattleJoinTicket.fetch(run.joiner.seat()!);
      if (ticket.isErr) throw ticket.error;
      const started = Date.now();
      const failure = await run.joinerRig.join(ticket.value.serverId, ticket.value.password, run.mods).then(
        () => undefined,
        (error: unknown) => error,
      );
      const elapsed = Date.now() - started;
      note(`join into the hung game ended after ${Math.round(elapsed / 1000)} s: ${String(failure)}`);
      expect(failure, "the join into a hung game failed").toBeDefined();
      expect(elapsed, "the join into a hung game failed in time").toBeLessThan(HUNG_JOIN_LIMIT_MS);
      run.joinerRig.endGame(parked);
      await joinBattle(run, battle);
      expect(run.joinerRig.liveGames().filter((pid) => pid !== parked).length, "the app relaunched Battlefront for the join").toBe(1);
      await finishBattle(run, battle.historyBefore, battle.hostMark);
    });
  });
});
