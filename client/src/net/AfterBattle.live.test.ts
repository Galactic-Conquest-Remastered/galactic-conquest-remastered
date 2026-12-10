// @vitest-environment node
// Live, headless check of what the app does with Battlefront after a battle: a Direct campaign plays one short Blast
// battle, both games leave to the menu, then the rig runs the app's own after-battle hand-off (`bf2_window`) against a
// stand-in map window. A game in front must end minimized with the map in front; a game behind another app must end
// minimized without taking the foreground from that app. Opt in with GC_LIVE_BATTLE=1 (`npm run test:after-battle`); it
// needs EA sign-in, IOI in the mods folder, and two games on this PC, and it takes the desktop's foreground while it runs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  MINUTE,
  joinBattle,
  leaveToMenu,
  note,
  openCampaign,
  startBattle,
  waitForBattleEnd,
  waitForHostAtMenu,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** A Blast world, so a short kill target ends the battle. */
const GALAXY = { id: "headless-after-battle", name: "Headless after battle", battle: { map: "Death Star II", gamemode: "Blast" } };

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("Battlefront after a battle (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let run: Campaign | undefined;

  beforeAll(async () => {
    run = await openCampaign(
      { galaxy: GALAXY, mods: IOI_MODS, hostEnv: { GC_BLAST_SCORE_LIMIT: "10" } },
      { rigs, sessions, started: (master) => masters.push(master) },
    );
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("hands the foreground from the game to the map, and never takes it from another app", { timeout: 45 * MINUTE }, async () => {
    if (!run) throw new Error("The campaign did not open");
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await waitForBattleEnd(run, battle.historyBefore);
    await leaveToMenu(run);
    await waitForHostAtMenu(run, battle.hostMark);

    const game = run.hostRig.liveGames()[0];
    if (game === undefined) throw new Error("The host's game is not running after the battle");
    const report = await run.hostRig.handOff(game);
    note(`hand-off: ${JSON.stringify(report)}`);

    expect(report.fromFront.gameWasInFront, "the game was in front before the hand-off").toBe(true);
    expect(report.fromFront.gameMinimized, "the game is minimized after the hand-off").toBe(true);
    expect(report.fromFront.foreground, "the map holds the foreground after the hand-off").toBe("map");

    expect(report.fromBehind.gameWasInFront, "another app was in front before the hand-off").toBe(false);
    expect(report.fromBehind.gameMinimized, "the game behind is minimized after the hand-off").toBe(true);
    expect(report.fromBehind.foreground, "the other app keeps the foreground").toBe("other");
    expect(run.hostRig.liveGames(), "the game still runs after both hand-offs").toContain(game);
  });
});
