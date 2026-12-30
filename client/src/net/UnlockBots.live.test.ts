// @vitest-environment node
// Live, headless battles with every shop category in Permanent unlock mode (`npm run test:unlock-bots`): bots spawn
// the reinforcements their side unlocked and nothing it did not; heroes stay with players on a side that has any, and
// an AI side's bots spawn the heroes the AI unlocked. It needs EA sign-in and two games on this PC.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { unitSpawns } from "./testing/BotSpawns.js";
import { GcMaster } from "./testing/GcMaster.js";
import { IOI_MODS, MINUTE, guardGames, joinBattle, note, openCampaign, signIn, startBattle, waitFor } from "./testing/LiveCampaign.js";
import { readMatchConfig, type MatchConfig } from "./testing/MatchConfig.js";
import { fastForward, goLive, openSingleplayer, startLiveBattle, waitForLiveEnd } from "./testing/SingleplayerCampaign.js";

const GALAXY = { id: "headless-unlock", name: "Headless Unlock", battle: { map: "Death Star II", gamemode: "Galactic Assault" } };
/** Every category in Permanent unlock mode, with the treasury to buy one of each. */
const SETTINGS = { allowAiReinforcements: true, gameplay: { startingUnits: 200, modes: { reinforcement: "unlock", vehicle: "unlock", hero: "unlock" } } };
/** Bots can afford anything at once, and the match runs fast enough for many respawns. */
const HOST_ENV = { GC_DEV: "1", GC_BOT_BP: "100000", GC_TIMESCALE: "4" };
/** The turn the AI side has had enough income to unlock a hero. */
const AI_TURN = Number(process.env.GC_UNLOCK_AI_TURN ?? "10");

/** The side's units of `category` it can spawn: an unlocked unit has no budget row, a locked one holds 0. */
function unlocked(config: MatchConfig, side: "a" | "b", category: string): string[] {
  return config.units
    .filter((unit) => unit.category === category && unit.side === side && !unit.itemId.startsWith("__locked:"))
    .filter((unit) => config.budget[side][unit.itemId] !== 0)
    .map((unit) => unit.itemId);
}

/** Fails when `side` spawned a reinforcement or hero it had not unlocked. */
function expectOnlyUnlocked(log: string, config: MatchConfig, side: "a" | "b"): void {
  for (const category of ["reinforcements", "heroes"]) {
    const allowed = unlocked(config, side, category);
    const spawns = unitSpawns(log, config, side, category);
    note(`side ${side} ${category}: unlocked ${allowed.join(", ") || "none"}; spawned ${JSON.stringify(spawns)}`);
    expect(Object.keys(spawns).filter((item) => !allowed.includes(item)), `side ${side} spawned locked ${category}`).toEqual([]);
  }
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("Permanent unlock battle bots (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("lets bots beside players take their side's unlocked reinforcements and no heroes", { timeout: 50 * MINUTE }, async () => {
    const run = await openCampaign({ galaxy: GALAXY, mods: IOI_MODS, settings: SETTINGS, hostEnv: HOST_ENV }, { rigs, sessions, started: (master) => masters.push(master) });
    const battle = await startBattle(run, async () => {
      // Side a is the host, side b the joiner; each buys its cheapest reinforcement and hero.
      for (const session of [run.host, run.joiner]) {
        for (const category of ["reinforcements", "heroes"]) {
          const rows = (session.getSnapshot().view?.shop?.items ?? []).flatMap((row) => (row.kind === "unit" && row.category === category && !row.unlimited ? [row] : []));
          const cheapest = rows.sort((x, y) => x.cost - y.cost)[0];
          if (!cheapest) throw new Error(`No ${category} to unlock`);
          const bought = await session.commands.buyItem(cheapest.id);
          if (bought.isErr) throw new Error(`Could not unlock ${cheapest.id}: ${JSON.stringify(bought.error)}`);
        }
      }
    });
    await joinBattle(run, battle);
    const config = readMatchConfig(run.pluginDir);
    const since = () => run.hostRig.logText().slice(battle.hostMark);
    const reinforced = (side: "a" | "b") => Object.keys(unitSpawns(since(), config, side, "reinforcements")).length > 0;
    try {
      await waitFor(() => reinforced("a") && reinforced("b"), "bot reinforcements on both sides", 8 * MINUTE, guardGames(run));
    } finally {
      for (const side of ["a", "b"] as const) {
        expectOnlyUnlocked(since(), config, side);
        expect(unitSpawns(since(), config, side, "heroes"), `bots on side ${side}, which has a player, took a hero`).toEqual({});
      }
    }
  });

  it("lets an AI side's bots take the reinforcements and heroes the AI unlocked", { timeout: 90 * MINUTE }, async () => {
    await Promise.all(rigs.splice(0).map((rig) => rig.stop()));
    const rig = await BattleRig.start("host", join(mkdtempSync(join(tmpdir(), "gc-unlock-rig-")), "host"), { env: HOST_ENV });
    rigs.push(rig);
    note(`signed in: ${await signIn(rig)}`);
    const campaign = await openSingleplayer(rig, { galaxy: GALAXY, mods: IOI_MODS, settings: SETTINGS }, { sessions, started: (master) => masters.push(master) });
    await fastForward(campaign, AI_TURN, "alternate");
    await goLive(campaign, { sessions });
    const battle = await startLiveBattle(campaign, GALAXY.battle);
    const config = readMatchConfig(campaign.live!.pluginDir);
    expect(unlocked(config, "b", "heroes"), `the AI unlocked a hero by turn ${AI_TURN} (raise GC_UNLOCK_AI_TURN)`).not.toEqual([]);
    await waitForLiveEnd(campaign, battle);
    const log = rig.logText().slice(battle.hostMark);
    expectOnlyUnlocked(log, config, "b");
    expect(unitSpawns(log, config, "b", "reinforcements"), "AI bots took a reinforcement").not.toEqual({});
    expect(unitSpawns(log, config, "b", "heroes"), "AI bots took a hero").not.toEqual({});
  });
});
