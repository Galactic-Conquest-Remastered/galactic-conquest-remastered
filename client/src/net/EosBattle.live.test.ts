// @vitest-environment node
// Live, headless two-PC battle with the campaign map over EOS: each rig is its own EOS player, the joiner reaches the
// host's gc-master only through Epic's relays with an `eos:` join code, fetches its battle ticket over that link, and
// joins the host's Battlefront server; the battle ends, gc-master records it, and both games return to the menu. Opt in
// with GC_LIVE_BATTLE=1 (`npm run test:eos-battle`); it needs EA sign-in, the EOS values in `.env`, IOI in the mods
// folder, internet, and two games on this PC.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  waitForBattleEnd,
  waitForHostAtMenu,
  watchGames,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** A Blast world, so a short kill target ends the battle. */
const GALAXY = { id: "headless-eos", name: "Headless EOS", battle: { map: "Kamino", gamemode: "Blast" } };
/** The prequel matchup, native to Kamino. */
const FACTIONS = { a: "galactic-republic", b: "separatist-alliance" };

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("A live battle with the campaign over EOS", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let run: Campaign | undefined;

  beforeAll(async () => {
    run = await openCampaign(
      { galaxy: GALAXY, mods: IOI_MODS, settings: { factions: FACTIONS }, network: "eos", hostEnv: { GC_BLAST_SCORE_LIMIT: "10" } },
      { rigs, sessions, started: (master) => masters.push(master) },
    );
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("joins the battle from an eos: campaign, ends it, and records the result", { timeout: 45 * MINUTE }, async () => {
    if (!run) throw new Error("The campaign did not open");
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const ended = await waitForBattleEnd(run, battle.historyBefore);
    expect(ended.battle?.kind === "failed", "the battle ended with a result").toBe(false);
    note("gc-master recorded the battle's result over the EOS campaign link");
    await leaveToMenu(run);
    await waitForHostAtMenu(run, battle.hostMark);
    await watchGames(run, SETTLE_MS, "games to settle after the battle");
  });
});
