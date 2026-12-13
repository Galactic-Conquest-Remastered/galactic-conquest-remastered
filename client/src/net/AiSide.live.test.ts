// @vitest-environment node
// Live singleplayer battle that checks the AI side's bots use what the AI bought. gc-master's own AI plays side B; the
// campaign is fast-forwarded with Kyber off (each battle settled by hand) to a chosen turn, then gc-master restarts on
// the same save with Kyber on and the human attacks until a battle on the chosen map and mode runs on this PC's game.
// The test reads the AI side's stock from the match config and the host's plugin lines, and fails when the AI holds no
// reinforcement, its bots never spawn one, a kit spawns past its stock, or the use reported is not the kits that died.
// Opt in with GC_LIVE_BATTLE=1 (`npm run test:ai-side`). It needs EA sign-in and the campaign's mods in the mods folder.
// Settings, all optional:
//   GC_AI_SIDE_TURN      turn the live battle starts from (default 8); earlier turns are fast-forwarded
//   GC_AI_SIDE_BATTLE    "<map>/<mode>" every world fights (default "Death Star II/Galactic Assault")
//   GC_AI_SIDE_MODS      bfplus or ioi (default bfplus)
//   GC_AI_SIDE_LEVEL     padawan, knight or master (default knight)
//   GC_AI_SIDE_CRUEL     1 for the cruel AI
//   GC_AI_SIDE_FACTIONS  "<human faction>,<AI faction>" (default "rebel-alliance,galactic-empire")
//   GC_AI_SIDE_WINNERS   who wins the fast-forwarded battles: alternate (default), human or ai
//   GC_AI_SIDE_REQUIRE_HERO  1 to fail when the AI holds a hero and its bots never spawn one
//   GC_AI_SIDE_TIMESCALE game speed of the battle (default 8; the plugin's GC_TIMESCALE)
// Fast-forwarded battles use no reinforcements, so the AI reaches the live battle with all it bought by then.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import { BFPLUS_MODS, HOST_STOPPED_LINE, IOI_MODS, MINUTE, checkGames, note, signIn, waitFor } from "./testing/LiveCampaign.js";
import { readMatchConfig, withoutDoubledLines, type MatchConfig } from "./testing/MatchConfig.js";
import { fastForward, goLive, openSingleplayer, startLiveBattle, waitForLiveEnd, type Winners } from "./testing/SingleplayerCampaign.js";

/** Reads an optional setting, failing on a value outside `allowed`. */
function setting<T extends string>(name: string, fallback: T, allowed: readonly T[]): T {
  const value = (process.env[name] ?? fallback) as T;
  if (!allowed.includes(value)) throw new Error(`${name}=${value}; expected one of ${allowed.join(", ")}`);
  return value;
}

const TURN = Number(process.env.GC_AI_SIDE_TURN ?? "8");
const [MAP, MODE] = (process.env.GC_AI_SIDE_BATTLE ?? "Death Star II/Galactic Assault").split("/").map((part) => part.trim());
const MODS = setting("GC_AI_SIDE_MODS", "bfplus", ["bfplus", "ioi"] as const);
const LEVEL = setting("GC_AI_SIDE_LEVEL", "knight", ["padawan", "knight", "master"] as const);
const CRUEL = process.env.GC_AI_SIDE_CRUEL === "1";
const [HUMAN_FACTION, AI_FACTION] = (process.env.GC_AI_SIDE_FACTIONS ?? "rebel-alliance,galactic-empire").split(",").map((part) => part.trim());
const WINNERS: Winners = setting("GC_AI_SIDE_WINNERS", "alternate", ["alternate", "human", "ai"] as const);
const REQUIRE_HERO = process.env.GC_AI_SIDE_REQUIRE_HERO === "1";
/** Game speed of the live battle, so a whole Galactic Assault round fits a short run. */
const TIMESCALE = process.env.GC_AI_SIDE_TIMESCALE ?? "8";
/** Blast's kill target on the host, so a Blast battle runs long enough for bots to earn reinforcement kits. */
const BLAST_SCORE_LIMIT = "60";

/** The AI side's stock in the battle, per shop category and item, from its spawn budget. */
type AiStock = Record<string, Record<string, number>>;

/** The AI side's stock: side B's budget (the ledger its bots spend from, since it has no humans) by unit category. */
function aiStock(config: MatchConfig): AiStock {
  const stock: AiStock = {};
  for (const [item, count] of Object.entries(config.budget.b)) {
    if (count <= 0) continue;
    const row = config.units.find((unit) => unit.itemId === item && (unit.side === "b" || unit.side === null));
    const category = row?.category ?? "unknown";
    (stock[category] ??= {})[item] = count;
  }
  return stock;
}

/** What the host's plugin logged for the AI side's bots in one battle. */
type AiLedger = { spawns: Record<string, number>; deaths: Record<string, number>; overQuota: string[]; used: Record<string, number> };

/** Counts each item `pattern` (group 1) matches in `text`. */
function countItems(text: string, pattern: RegExp): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const match of text.matchAll(pattern)) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  return counts;
}

/** Reads the AI side's bot lines from the host's log after `hostMark`: spawns and deaths on side B's main ledger (no
 * `pool=bots`, the quota only bots on a side with humans use), over-quota spawns, and the use reported at the end. */
function readAiLedger(rig: BattleRig, hostMark: number): AiLedger {
  const text = withoutDoubledLines(rig.logText().slice(hostMark));
  const spawns = countItems(text, /gc-conquest: bot spawn consumed (\S+) side=b left=-?\d+\s*$/gm);
  const deaths = countItems(text, /gc-conquest: kit death (\S+) side=b bot=true\s*$/gm);
  const overQuota = [...text.matchAll(/gc-conquest: kit spawn over quota (\S+) side=b bot=\w+/g)].map((match) => match[1]);
  const end = /gc-conquest: match end used=(\{.*\})\s*$/m.exec(text);
  if (!end) throw new Error("The host's plugin logged no match-end use line");
  const used = (JSON.parse(end[1]) as { stock: Record<"a" | "b", Record<string, number> | undefined> }).stock.b ?? {};
  return { spawns, deaths, overQuota, used };
}

/** Sum of `counts` over `items`. */
function total(counts: Record<string, number>, items: string[]): number {
  return items.reduce((sum, item) => sum + (counts[item] ?? 0), 0);
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("AI-side bots in a live singleplayer battle", () => {
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let rig: BattleRig | undefined;

  beforeAll(async () => {
    rig = await BattleRig.start("host", join(mkdtempSync(join(tmpdir(), "gc-ai-side-rig-")), "host"), { env: { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT, GC_TIMESCALE: TIMESCALE } });
    note(`signed in: ${await signIn(rig)}`);
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await rig?.stop();
  });

  const label = `turn ${TURN}, ${MAP} ${MODE}, ${MODS}, ${LEVEL}${CRUEL ? " cruel" : ""} ${AI_FACTION}, ${TIMESCALE}x`;
  it(`AI-side bots spawn the reinforcements the AI bought, within its stock (${label})`, { timeout: 90 * MINUTE }, async () => {
    if (!rig) throw new Error("The rig did not start");
    const campaign = await openSingleplayer(
      rig,
      {
        galaxy: { id: "headless-ai-side", name: "Headless AI side", battle: { map: MAP, gamemode: MODE } },
        mods: MODS === "bfplus" ? BFPLUS_MODS : IOI_MODS,
        settings: { factions: { a: HUMAN_FACTION, b: AI_FACTION }, botDifficulty: LEVEL, cruelAi: CRUEL },
      },
      { sessions, started: (master) => masters.push(master) },
    );
    await fastForward(campaign, TURN, WINNERS);
    await goLive(campaign, { sessions });
    const battle = await startLiveBattle(campaign, { map: MAP, gamemode: MODE });

    const config = readMatchConfig(campaign.live!.pluginDir);
    const stock = aiStock(config);
    note(`AI side's stock on turn ${battle.view.turn}: ${JSON.stringify(stock)}`);
    const reinforcements = Object.keys(stock.reinforcements ?? {});
    const heroes = Object.keys(stock.heroes ?? {});
    expect(reinforcements.length, `the AI holds reinforcements on turn ${battle.view.turn} (raise GC_AI_SIDE_TURN)`).toBeGreaterThan(0);

    await waitForLiveEnd(campaign, battle);
    const ledger = readAiLedger(rig, battle.hostMark);
    note(`AI bots' spawns ${JSON.stringify(ledger.spawns)}; deaths ${JSON.stringify(ledger.deaths)}; use reported ${JSON.stringify(ledger.used)}`);

    expect(ledger.overQuota, "no AI-side kit spawned past the AI's stock").toEqual([]);
    for (const [item, spawns] of Object.entries(ledger.spawns)) {
      expect(spawns, `AI bots' ${item} spawns within the ${config.budget.b[item] ?? 0} the AI held`).toBeLessThanOrEqual(config.budget.b[item] ?? 0);
      expect(ledger.used[item] ?? 0, `${item} use reported is the kits that died (${spawns} spawned, ${ledger.deaths[item] ?? 0} died)`).toBe(
        Math.min(spawns, ledger.deaths[item] ?? 0),
      );
    }
    expect(total(ledger.spawns, reinforcements), `AI bots spawned a reinforcement the AI bought (${reinforcements.join(", ")})`).toBeGreaterThan(0);
    const heroSpawns = total(ledger.spawns, heroes);
    note(`AI heroes held: ${heroes.join(", ") || "none"}; spawned by its bots: ${heroSpawns}`);
    if (REQUIRE_HERO && heroes.length > 0) expect(heroSpawns, "AI bots spawned a hero the AI bought").toBeGreaterThan(0);

    // gc-master's stop sends the game, which hosted the battle, back to the menu.
    await waitFor(() => rig!.logHasSince(battle.hostMark, HOST_STOPPED_LINE), "the game back at the menu", 3 * MINUTE, () => checkGames([rig!]));
  });
});
