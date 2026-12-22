// @vitest-environment node
// Live, headless two-PC smoke sample after a Battlefront II or Kyber update: a few short Blast battles per mod tier, each
// one campaign that boots, parks, hosts, joins, plays the battle to its end and returns both games to the menu. Pick the
// tier with GC_SAMPLE_TIER: `vanilla` (no mods), `ioi` (IOI 7.02 and its compatibility patch), or `eralock` (IOI plus the
// bundled EraLock OT pack, Original Trilogy sides on non-native maps). Opt in with GC_LIVE_BATTLE=1
// (`npm run test:sample`). It needs EA sign-in and two games on this PC; the ioi and eralock tiers need IOI in the mods folder.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  LIMITS_LINE,
  limitsExpected,
  MINUTE,
  SETTLE_MS,
  joinBattle,
  logMarks,
  note,
  openCampaign,
  startBattle,
  startRigs,
  waitForBattleEnd,
  waitForHold,
  watchGames,
  type TestBattle,
} from "./testing/LiveCampaign.js";

/** One sampled battle: its matchup and the world every planet fights it on. */
type Sample = { id: string; factions: { a: string; b: string }; battle: TestBattle };

/** A mod tier: the campaign's synced mods, whether EraLocks may load, and the battles sampled on it. */
type Tier = { mods: typeof IOI_MODS; expandedMaps: boolean; eraLock?: string; samples: Sample[] };

const OT = { a: "rebel-alliance", b: "galactic-empire" };
const PREQUEL = { a: "galactic-republic", b: "separatist-alliance" };
const SEQUEL = { a: "resistance", b: "first-order" };

/** Tiers by GC_SAMPLE_TIER; native-map battles on the first two, the EraLock OT pack's retargeted maps on the last. */
const TIERS: Record<string, Tier> = {
  vanilla: {
    mods: [],
    expandedMaps: false,
    samples: [
      { id: "ot-death-star-ii", factions: OT, battle: { map: "Death Star II", gamemode: "Blast" } },
      { id: "prequel-kamino", factions: PREQUEL, battle: { map: "Kamino", gamemode: "Blast" } },
    ],
  },
  ioi: {
    mods: IOI_MODS,
    expandedMaps: false,
    samples: [
      { id: "ot-death-star-ii", factions: OT, battle: { map: "Death Star II", gamemode: "Blast" } },
      { id: "sequel-takodana", factions: SEQUEL, battle: { map: "Takodana", gamemode: "Blast" } },
    ],
  },
  eralock: {
    mods: IOI_MODS,
    expandedMaps: true,
    eraLock: "EraLock_OT",
    samples: [
      { id: "ot-on-naboo", factions: OT, battle: { map: "Naboo", gamemode: "Blast" } },
      { id: "ot-on-takodana", factions: OT, battle: { map: "Takodana", gamemode: "Blast" } },
    ],
  },
};

const TIER_ID = process.env.GC_SAMPLE_TIER ?? "vanilla";
const TIER = TIERS[TIER_ID];
/** Blast's kill target, so each sampled battle ends in a few minutes. */
const BLAST_SCORE_LIMIT = "10";

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

// One campaign per sample, in order; the rigs and their parked games carry over (every sample of a tier has its mods).
describe.skipIf(!enabled)(`Update sample: ${TIER_ID} battles over Direct (live)`, () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let shared: { hostRig: BattleRig; joinerRig: BattleRig } | undefined;

  beforeAll(async () => {
    if (!TIER) throw new Error(`Unknown GC_SAMPLE_TIER ${TIER_ID}; known: ${Object.keys(TIERS).join(", ")}`);
    shared = await startRigs(mkdtempSync(join(tmpdir(), "gc-sample-rigs-")), { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT });
    rigs.push(shared.hostRig, shared.joinerRig);
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  for (const sample of TIER?.samples ?? []) {
    it(`${sample.id}: boots, joins, plays to the end and returns to the menu (${sample.battle.map} ${sample.battle.gamemode})`, { timeout: 45 * MINUTE }, async () => {
      if (!shared) throw new Error("The rigs did not start");
      const run = await openCampaign(
        {
          galaxy: { id: `sample-${TIER_ID}-${sample.id}`, name: `Sample ${TIER_ID} ${sample.id}`, battle: sample.battle },
          mods: TIER.mods,
          settings: { factions: sample.factions, expandedMaps: TIER.expandedMaps },
          rigs: shared,
        },
        { rigs, sessions, started: (master) => masters.push(master) },
      );
      const loaded = run.mods.map((mod) => mod.name);
      expect(loaded.some((name) => name.startsWith("EraLock")), `EraLock in the battle mods (${loaded.join(", ") || "none"})`).toBe(TIER.eraLock !== undefined);
      if (TIER.eraLock) expect(loaded, "the tier's EraLock pack").toContain(TIER.eraLock);
      const battle = await startBattle(run);
      await joinBattle(run, battle);
      const joined = logMarks(run);
      const ended = await waitForBattleEnd(run, battle.historyBefore);
      await waitForHold(run, joined);
      await watchGames(run, SETTLE_MS, "games to settle after the battle");
      expect(ended.battle.historyCount, "battle recorded").toBeGreaterThan(battle.historyBefore);
      expect(run.joinerRig.logHasSince(battle.joinerMark, LIMITS_LINE), "the joiner's client got its limits").toBe(limitsExpected(run.mods));
      note(`${TIER_ID} ${sample.id}: battle played to its end and both games are back at the menu`);
      await masters.pop()?.stop();
    });
  }
});
