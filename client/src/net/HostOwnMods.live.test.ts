// @vitest-environment node
// Live, headless two-PC battles with a client-side mod only the host has, named by GC_HOST_OWN_MOD as "name|version":
// the host's warmed game must host the battles with it, and the joiner, who does not load it, must still get in.
// `GC_HOST_OWN_MOD="<name>|<version>" npm run test:own-mods`; needs EA sign-in, two games, and the mod in Kyber's folder.
// GC_WATCH_MINUTES=n checks nothing: it opens a Galactic Assault with the host on the Separatists, who own Darth Maul
// and have battle points to spare, and keeps it up n minutes for someone to play.
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  CLONE_WARS_FACTIONS,
  IOI_MODS,
  MINUTE,
  SETTLE_MS,
  joinBattle,
  logMarks,
  note,
  openCampaign,
  startBattle,
  waitForBattleEnd,
  waitForHold,
  watchGames,
} from "./testing/LiveCampaign.js";

/** The host's client-side mod, as "name|version". */
const [OWN_NAME, OWN_VERSION] = (process.env.GC_HOST_OWN_MOD ?? "").split("|");
/** The test galaxy: the classic galaxy with every world fought as Galactic Assault on Kamino, a Clone Wars world. */
const GALAXY = { id: "headless-clone-wars", name: "Headless Clone Wars", battle: { map: "Kamino", gamemode: "Galactic Assault" } };
/** Battles played on the one warmed game: the first starts its server, the second changes its level. */
const ROUNDS = 2;

/** Minutes the match for a person to look at stays up (GC_WATCH_MINUTES); 0 runs the check instead. */
const WATCH_MINUTES = Math.max(0, Number(process.env.GC_WATCH_MINUTES) || 0);

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available() && !!OWN_NAME && !!OWN_VERSION;

describe.skipIf(!enabled)("A host's client-side mod (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  let master: GcMaster | undefined;

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    await master?.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it.skipIf(WATCH_MINUTES > 0)("loads in the host's battles and is not asked of the joiner", { timeout: 80 * MINUTE }, async () => {
    const hostData = mkdtempSync(join(tmpdir(), "gc-own-mods-"));
    const run = await openCampaign(
      {
        galaxy: GALAXY,
        mods: IOI_MODS,
        settings: { factions: CLONE_WARS_FACTIONS },
        hostOwnMods: [{ name: OWN_NAME!, version: OWN_VERSION! }],
        hostEnv: { GC_DATA_DIR: hostData, GC_SPLIT_HUMANS: "1" },
      },
      { rigs, sessions, started: (started) => (master = started) },
    );
    const warm = run.hostRig.liveGames()[0];
    for (let round = 1; round <= ROUNDS; round++) {
      const battle = await startBattle(run);
      await joinBattle(run, battle);
      expect(run.hostRig.liveGames(), `battle ${round} is hosted by the warmed game`).toEqual([warm]);
      expect(run.hostRig.deadGames(), `no host game was closed for battle ${round}`).toEqual([]);
      const joined = logMarks(run);
      await waitForBattleEnd(run, battle.historyBefore);
      await waitForHold(run, joined);
      await watchGames(run, SETTLE_MS, "games to settle in the idle hold");
      note(`battle ${round}: the host kept its warmed game and the joiner got in without ${OWN_NAME}`);
    }
    const lists = readdirSync(hostData).filter((file) => file.startsWith("raw-mods-") && file.endsWith(".json"));
    expect(lists, "the host wrote one load list, for its warm-up").toHaveLength(1);
    const loaded = (JSON.parse(readFileSync(join(hostData, lists[0]!), "utf8")) as { modPaths: string[] }).modPaths;
    note(`host loaded: ${loaded.join(", ")}`);
    expect(loaded.length, "the host's game loads more files than the campaign's mods").toBeGreaterThan(run.mods.length);
  });

  it.runIf(WATCH_MINUTES > 0)("stays up for a person to play Darth Maul", { timeout: (WATCH_MINUTES + 40) * MINUTE }, async () => {
    const run = await openCampaign(
      {
        galaxy: GALAXY,
        mods: IOI_MODS,
        settings: {
          factions: { a: CLONE_WARS_FACTIONS.b, b: CLONE_WARS_FACTIONS.a },
          gameplay: { startingUnits: 80 },
        },
        hostOwnMods: [{ name: OWN_NAME!, version: OWN_VERSION! }],
        // GC_DEV gives the humans battle points and keeps the game in a window.
        hostEnv: { GC_DEV: "1", GC_SPLIT_HUMANS: "1" },
      },
      { rigs, sessions, started: (started) => (master = started) },
    );
    const battle = await startBattle(run, async () => {
      const bought = await run.host.commands.buyItem("maul");
      if (bought.isErr) throw new Error(`could not buy Darth Maul: ${JSON.stringify(bought.error)}`);
      // A second one, so a bot taking the first still leaves one for the person.
      const spare = await run.host.commands.buyItem("maul");
      note(`a second Darth Maul: ${spare.isOk ? "bought" : JSON.stringify(spare.error)}`);
    });
    await joinBattle(run, battle);
    note(`ready: pick Darth Maul in the Separatist window; this match stays up ${WATCH_MINUTES} minutes`);
    await watchGames(run, WATCH_MINUTES * MINUTE, "the match being played");
  });
});
