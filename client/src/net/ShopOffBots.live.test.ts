// @vitest-environment node
// Live, headless two-PC battle with the shop off (`npm run test:shop-off`): bots on both teams must keep their
// reinforcement and hero lists and spawn reinforcements, as in the unmodded game. One case with IOI and one with
// Battlefront+. It needs EA sign-in and two games on this PC.
import { afterAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { GcMaster } from "./testing/GcMaster.js";
import { BattleRig } from "./testing/BattleRig.js";
import { BFPLUS_MODS, IOI_MODS, MINUTE, guardGames, joinBattle, note, openCampaign, startBattle, waitFor } from "./testing/LiveCampaign.js";

/** Every world fights Galactic Assault, a mode whose bots take reinforcements. */
const GALAXY = { id: "headless-shop-off", name: "Headless Shop Off", battle: { map: "Death Star II", gamemode: "Galactic Assault" } };
/** Bots can afford any reinforcement at once, and the match runs fast enough for many respawns. */
const HOST_ENV = { GC_DEV: "1", GC_BOT_BP: "100000", GC_TIMESCALE: "4" };
/** A bot list the module's filter emptied. */
const EMPTIED_LIST = /\[GCAiKit\] bot list team=\d AutoPlayer\w+ kept=0\/[1-9]\d*/g;

/** How many reinforcement spawns the plugin logged for `team`; the idle humans never pick one, so they are bots'. */
function reinforcementSpawns(log: string, team: 1 | 2): number {
  return log.match(new RegExp(`GC_KIT team=${team} .*kit=\\S*Kit_Special_`, "gi"))?.length ?? 0;
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled).each([
  { pack: "IOI", mods: IOI_MODS },
  { pack: "Battlefront+", mods: BFPLUS_MODS },
])("Shop-off battle bots with $pack (live)", ({ mods }) => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  let master: GcMaster | undefined;

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    await master?.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("lets bots on both teams take reinforcements", { timeout: 50 * MINUTE }, async () => {
    const run = await openCampaign(
      { galaxy: GALAXY, mods, settings: { shopEnabled: false }, hostEnv: HOST_ENV },
      { rigs, sessions, started: (started) => (master = started) },
    );
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    const since = () => run.hostRig.logText().slice(battle.hostMark);
    try {
      await waitFor(
        () => reinforcementSpawns(since(), 1) > 0 && reinforcementSpawns(since(), 2) > 0,
        "bot reinforcements on both teams",
        8 * MINUTE,
        guardGames(run),
      );
    } finally {
      const emptied = since().match(EMPTIED_LIST) ?? [];
      note(`reinforcement spawns: team 1 ${reinforcementSpawns(since(), 1)}, team 2 ${reinforcementSpawns(since(), 2)}; emptied bot lists: ${emptied.length}`);
      expect(emptied, "bot lists the module emptied").toEqual([]);
    }
  });
});
