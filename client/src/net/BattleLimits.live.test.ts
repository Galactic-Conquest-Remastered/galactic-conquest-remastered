// @vitest-environment node
// Live, headless two-PC battles that check the campaign's limits reach both games: one campaign per era (Original
// Trilogy, Prequel, Sequel, each on a native Blast world), where side B buys upgrades and a unit first so the sides
// differ. For each battle it reads gc-master's match config and checks it against the campaign's shop, the host
// server's unlock masks, and what each game's client applied (Kyber.GcLimitsDump): star card levels, revoked gun,
// attachment and star card unlocks, and reinforcement counts, plus the unlock bits the host's engine holds for each
// server player (the game's own ownership answer) against the mask we asked for. Bots may take reinforcements (allowAiReinforcements), and
// after each battle the bots' quota use is checked against the host's spawn and death lines (and no limited kit may spawn
// past its stock: the plugin's over-quota line fails the run): a reinforcement counts as
// used only when it died, so one alive at the end of the round stays in stock. Opt in with GC_LIVE_BATTLE=1 (`npm run test:limits`);
// GC_LIMITS_ERAS=ot,prequel,sequel,bfplus picks eras (default the three IOI ones; `npm run test:bfplus` runs bfplus alone). The bfplus case plays Battlefront+
// Galactic Assault on Death Star II, where BF+ specials spawn: side B buys a BF+ reinforcement, no gun or star-card
// limits may be sent, and both factions' BF+ rows (and the other eras' BF+ heroes, locked) must be in the reinforcement
// table. It needs EA sign-in, IOI (or Battlefront+) in the mods folder, and two games on this PC.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  BFPLUS_MODS,
  IOI_MODS,
  MINUTE,
  SETTLE_MS,
  guardGames,
  joinBattle,
  leaveToMenu,
  note,
  openCampaign,
  startBattle,
  startRigs,
  waitFor,
  waitForBattleEnd,
  waitForHostAtMenu,
  watchGames,
  type Campaign,
  type TestBattle,
} from "./testing/LiveCampaign.js";
import { readMatchConfig as readConfigIn, withoutDoubledLines, type MatchConfig } from "./testing/MatchConfig.js";
import type { CampaignView } from "./wire/view.js";

/** One era's campaign: its matchup and world; `bfplus` plays Battlefront+, `expandedMaps` loads its EraLock mod, `buySideA` buys one unit for side A. */
type Era = { id: string; factions: { a: string; b: string }; battle: TestBattle; bfplus?: boolean; expandedMaps?: boolean; buySideA?: string };

const ERAS: Era[] = [
  { id: "ot", factions: { a: "rebel-alliance", b: "galactic-empire" }, battle: { map: "Death Star II", gamemode: "Blast" } },
  { id: "prequel", factions: { a: "galactic-republic", b: "separatist-alliance" }, battle: { map: "Kamino", gamemode: "Blast" } },
  { id: "sequel", factions: { a: "resistance", b: "first-order" }, battle: { map: "Takodana", gamemode: "Blast" } },
  { id: "bfplus", factions: { a: "rebel-alliance", b: "galactic-empire" }, battle: { map: "Death Star II", gamemode: "Galactic Assault" }, bfplus: true },
  { id: "empire-cis", factions: { a: "galactic-empire", b: "separatist-alliance" }, battle: { map: "Death Star II", gamemode: "Strike" }, expandedMaps: true, buySideA: "empire-rocket-trooper" },
];
/** The eras this run covers, from GC_LIMITS_ERAS (default the IOI ones). */
const PICKED = new Set((process.env.GC_LIMITS_ERAS ?? "ot,prequel,sequel").split(",").map((id) => id.trim()));

/** Ids of a faction's items that need Battlefront+, from its shipped file. */
function bfplusItems(faction: string): string[] {
  const file = resolve(__dirname, `../../../content/factions/${faction}.faction.json`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { items: Array<{ id: string; requires?: string }> };
  return parsed.items.filter((item) => item.requires === "battlefront-plus").map((item) => item.id);
}
/** Blast's kill target: long enough for the dump to run and for bots to earn reinforcement kits (IOI bots first took one
 * after about 70 spawns in the 2026-12-02 runs). */
const BLAST_SCORE_LIMIT = "60";
/** Switch every game of the run gets: the limits dump command (the host also gets its Blast kill target). */
const GAME_ENV = { GC_LIMITS_DUMP: "1" };
/** Upgrades side B buys before its first battle, so its limits differ from side A's. */
const SIDE_B_UPGRADES = ["star-level", "gun-tier", "gun-attachments", "star-unlocks"];
/** Starting treasury in units: enough for side B to buy a rung of every upgrade and a limited unit. */
const STARTING_UNITS = 40;
/** How long after the joiner's limits arrive the dump waits, so the side resync and spawn screen have run. */
const DUMP_DELAY_MS = 15_000;
/** The Kyber log line the dump writes. */
const DUMP_MARK = "[GCLimits] {";
/** The Kyber log line the dump adds on a game that runs the server. */
const SERVER_DUMP_MARK = "[GCLimitsServer] {";

/** What one game's client applied, as Kyber.GcLimitsDump logs it. */
type ClientLimits = {
  team: number;
  levels: [number, number];
  catalogReady: boolean;
  unlockMapReady: boolean;
  mappedCards: number;
  revokedCards: number;
  revoked: number[];
  reinforcements: Array<{ kit: string; cur: number; start: number }>;
  locked: string[];
};

/** One server player's engine unlock array against the revoked set our mask asked for, as the host's dump logs it. */
type ServerPlayerUnlocks = {
  name: string;
  team: number;
  bot: boolean;
  readable: boolean;
  bits: number;
  cleared: number;
  expected: number;
  missingCount: number;
  extraCount: number;
};

/** The gear part of a match config, which an IOI campaign must carry. */
function gearOf(config: MatchConfig): Required<Pick<MatchConfig, "revokedUnlocks" | "starLevels" | "progressionTiers">> {
  const { revokedUnlocks, starLevels, progressionTiers } = config;
  if (!revokedUnlocks || !starLevels || !progressionTiers) throw new Error("The match config carries no gun or star-card limits");
  return { revokedUnlocks, starLevels, progressionTiers };
}

/** Reads the battle's match config from the host's plugin folder; gc-master deletes it when the battle stops. */
function readMatchConfig(campaign: Campaign): MatchConfig {
  return readConfigIn(campaign.pluginDir);
}

/** The Kyber team a side plays as in this battle. */
function teamOf(config: MatchConfig, side: "a" | "b"): number {
  const entry = Object.entries(config.teams).find(([, value]) => value === side);
  if (!entry) throw new Error(`The match config seats no team on side ${side}: ${JSON.stringify(config.teams)}`);
  return Number(entry[0]);
}

/** The JSON object of the first `mark` line in `rig`'s log after `from`. */
function dumpLine<T>(rig: BattleRig, from: number, mark: string): T {
  const text = rig.logText();
  const at = text.indexOf(mark, from);
  const end = text.indexOf("\n", at);
  return JSON.parse(text.slice(at + mark.length - 1, end >= 0 ? end : undefined).trim()) as T;
}

/** The side the match config seats on Kyber team `team`. */
function sideOf(config: MatchConfig, team: number): "a" | "b" {
  const side = config.teams[String(team)];
  if (side !== "a" && side !== "b") throw new Error(`The match config seats no side on team ${team}: ${JSON.stringify(config.teams)}`);
  return side;
}

/** Asks `rig`'s game for its applied limits and reads the dump lines it logs; the server part only comes from a host. */
async function dumpLimits(campaign: Campaign, rig: BattleRig, withServer = false): Promise<{ client: ClientLimits; server: ServerPlayerUnlocks[] }> {
  const mark = rig.logText().length;
  await rig.call("console", { line: "Kyber.GcLimitsDump" });
  const last = withServer ? SERVER_DUMP_MARK : DUMP_MARK;
  await waitFor(() => rig.logHasSince(mark, last), `${rig.name}'s limits dump`, MINUTE, guardGames(campaign));
  const server = withServer ? dumpLine<{ players: ServerPlayerUnlocks[] }>(rig, mark, SERVER_DUMP_MARK).players : [];
  return { client: dumpLine<ClientLimits>(rig, mark, DUMP_MARK), server };
}

/** The kits a client on `side` must hold a reinforcement count for: every kit of each unit `side` budgets. */
function budgetedKits(config: MatchConfig, side: "a" | "b"): string[] {
  return config.units
    .filter((row) => (row.side === side || row.side === null) && typeof config.budget[side][row.itemId] === "number")
    .flatMap((row) => row.assetNames);
}

/** How long a joiner's game may take to receive its side's whole reinforcement table. The server sends it all at once,
 * but the event stream delivers it over many seconds: Battlefront+ tables run to ~70 lines, plus a first table for
 * the wrong side when the joiner is moved to its team after joining. */
const STORE_TIMEOUT_MS = 3 * MINUTE;

/** Dumps `rig`'s client limits until its reinforcement store holds every budgeted kit of the side its team plays (or
 * STORE_TIMEOUT_MS passes, when the last dump is returned for the checks to report), and notes how long that took. */
async function dumpWhenStored(campaign: Campaign, rig: BattleRig, config: MatchConfig): Promise<ClientLimits> {
  const started = Date.now();
  for (;;) {
    const limits = (await dumpLimits(campaign, rig)).client;
    const side = config.teams[String(limits.team)];
    const stored = new Set(limits.reinforcements.map((entry) => entry.kit));
    const missing = side === "a" || side === "b" ? budgetedKits(config, side).filter((kit) => !stored.has(kit)) : ["(no side yet)"];
    const waited = Math.round((Date.now() - started) / 1000);
    if (missing.length === 0 || Date.now() - started > STORE_TIMEOUT_MS) {
      note(`${rig.name}'s reinforcement store after ${waited}s: ${stored.size} kit(s), ${missing.length} missing`);
      return limits;
    }
    note(`${rig.name}'s reinforcement store after ${waited}s: ${stored.size} kit(s), ${missing.length} still missing`);
    await watchGames(campaign, 5_000, `${rig.name}'s reinforcement table to arrive`);
  }
}

/** The rung `side`'s shop holds of upgrade `item`, from that side's own view. */
function rung(view: CampaignView, item: string): number {
  const row = view.shop?.items.find((entry) => entry.id === item);
  if (!row || row.kind !== "upgrade") throw new Error(`No upgrade ${item} in the ${view.shop?.side ?? "?"} shop`);
  return row.ownedIndex;
}

/** Buys each of side B's upgrades once and the cheapest unit it can afford, from the joiner's seat (side B's commander). */
async function buyForSideB(campaign: Campaign): Promise<void> {
  const view = campaign.joiner.getSnapshot().view!;
  for (const item of SIDE_B_UPGRADES) {
    const result = await campaign.joiner.commands.buyItem(item);
    note(`side B buys ${item}: ${result.isOk ? "ok" : JSON.stringify(result.error)}`);
  }
  const units = (view.shop?.items ?? []).filter((entry) => entry.kind === "unit" && !entry.unlimited).sort((x, y) => (x.kind === "unit" && y.kind === "unit" ? x.cost - y.cost : 0));
  const unit = units[0];
  if (unit) {
    const result = await campaign.joiner.commands.buyItem(unit.id);
    note(`side B buys unit ${unit.id}: ${result.isOk ? "ok" : JSON.stringify(result.error)}`);
  }
  await waitFor(() => rung(campaign.joiner.getSnapshot().view!, "star-level") > 0, "side B's star level purchase in its view", MINUTE);
}

/** Buys side B's cheapest Battlefront+ reinforcement from the joiner's seat; returns its id. */
async function buyBfplusForSideB(campaign: Campaign, faction: string): Promise<string> {
  const ids = new Set(bfplusItems(faction));
  const view = campaign.joiner.getSnapshot().view!;
  const units = (view.shop?.items ?? []).filter((entry) => entry.kind === "unit" && ids.has(entry.id) && entry.category === "reinforcements");
  const unit = units.sort((x, y) => (x.kind === "unit" && y.kind === "unit" ? x.cost - y.cost : 0))[0];
  if (!unit) throw new Error(`Side B's shop sells no Battlefront+ reinforcement: ${(view.shop?.items ?? []).map((entry) => entry.id).join(", ")}`);
  const result = await campaign.joiner.commands.buyItem(unit.id);
  if (result.isErr) throw new Error(`side B could not buy ${unit.id}: ${JSON.stringify(result.error)}`);
  note(`side B buys Battlefront+ unit ${unit.id}`);
  await waitFor(() => (Object.fromEntries(campaign.joiner.getSnapshot().view!.stock.b?.pool ?? [])[unit.id] ?? 0) > 0, `side B's ${unit.id} in its stock`, MINUTE);
  return unit.id;
}

/** Checks a Battlefront+ campaign: no upgrades in either shop, no gear limits in the config, both factions' BF+ rows in the
 * reinforcement table with their kits, the other eras' BF+ heroes locked, and the bought BF+ unit in side B's budget. */
function expectBfplusConfig(config: MatchConfig, views: Record<"a" | "b", CampaignView>, factions: { a: string; b: string }, bought: string): void {
  for (const side of ["a", "b"] as const) {
    const upgrades = (views[side].shop?.items ?? []).filter((entry) => entry.kind === "upgrade").map((entry) => entry.id);
    expect(upgrades, `side ${side}'s shop sells no upgrades with Battlefront+`).toEqual([]);
    for (const id of bfplusItems(factions[side])) {
      const row = config.units.find((unit) => unit.itemId === id && unit.side === side);
      expect(row, `side ${side}'s Battlefront+ row ${id}`).toBeDefined();
      expect(row!.assetNames.length, `${id}'s kits`).toBeGreaterThan(0);
    }
  }
  expect(config.revokedUnlocks, "no revoked unlocks with Battlefront+").toBeUndefined();
  expect(config.starLevels, "no star levels with Battlefront+").toBeUndefined();
  expect(config.progressionTiers, "no bot progression with Battlefront+").toBeUndefined();
  const locked = config.units.filter((unit) => unit.itemId.startsWith("__locked:galactic-republic:")).map((unit) => unit.itemId);
  expect(locked, "the Republic's BF+ heroes are locked in an OT battle").toContain("__locked:galactic-republic:ahsoka");
  expect(config.budget.b[bought] ?? 0, `side B's budget for ${bought}`).toBeGreaterThan(0);
}

/** Checks that the match config carries what each side's shop holds. */
function expectConfigMatchesShop(config: MatchConfig, views: Record<"a" | "b", CampaignView>): void {
  const gear = gearOf(config);
  for (const side of ["a", "b"] as const) {
    const view = views[side];
    expect(gear.starLevels[side], `side ${side} star level`).toBe(rung(view, "star-level"));
    expect(gear.progressionTiers[side].gunTier, `side ${side} gun tier`).toBe(rung(view, "gun-tier"));
    expect(gear.progressionTiers[side].attachmentTier, `side ${side} attachment tier`).toBe(rung(view, "gun-attachments"));
    expect(gear.progressionTiers[side].cardRank, `side ${side} star unlock rung`).toBe(rung(view, "star-unlocks"));
    for (const [item, count] of view.stock[side]?.pool ?? []) {
      if (count > 0) expect(config.budget[side][item] ?? 0, `side ${side} budget for ${item}`).toBeGreaterThanOrEqual(count);
    }
  }
  // Side B bought upgrades, so it loses fewer unlocks than side A.
  expect(gear.revokedUnlocks.b.length, "side B's purchases left it fewer revoked unlocks").toBeLessThan(gear.revokedUnlocks.a.length);
}

/** Checks one game client's applied limits against its side's part of the match config. */
function expectClientApplied(label: string, limits: ClientLimits, config: MatchConfig, side: "a" | "b"): void {
  const team = teamOf(config, side);
  expect(limits.team, `${label}: local team`).toBe(team);
  if (config.revokedUnlocks) {
    const gear = gearOf(config);
    expect(limits.levels[team - 1], `${label}: star card level`).toBe(gear.starLevels[side]);
    expect(limits.catalogReady && limits.unlockMapReady, `${label}: star card catalog and unlock map resolved`).toBe(true);
    expect(limits.revoked, `${label}: revoked unlock bits`).toEqual([...gear.revokedUnlocks[side]].sort((x, y) => x - y));
    expect(limits.revokedCards, `${label}: revoked star cards`).toBeLessThanOrEqual(limits.mappedCards);
  } else {
    expect(limits.revoked, `${label}: no unlock bits revoked without gear limits`).toEqual([]);
  }
  const stored = new Map(limits.reinforcements.map((entry) => [entry.kit, entry]));
  for (const unit of config.units.filter((row) => row.side === side || row.side === null)) {
    const start = config.budget[side][unit.itemId];
    if (typeof start !== "number") continue;
    for (const kit of unit.assetNames) {
      const entry = stored.get(kit);
      expect(entry, `${label}: reinforcement count for ${unit.itemId} (${kit})`).toBeDefined();
      expect(entry!.start, `${label}: starting count for ${unit.itemId}`).toBe(start);
      expect(entry!.cur, `${label}: count left for ${unit.itemId}`).toBeLessThanOrEqual(start);
    }
  }
}

/** Checks the host engine's unlock array for each human player holds exactly the bits our mask revoked, and (when the
 * two games sit on different teams) that the mask is their side's config. */
function expectEngineUnlocks(players: ServerPlayerUnlocks[], config: MatchConfig, seated: boolean): void {
  const humans = players.filter((player) => !player.bot);
  expect(humans.length, "human players on the host server").toBe(2);
  for (const player of humans) {
    const side = config.teams[String(player.team)];
    expect(player.readable, `${player.name}: engine unlock array readable`).toBe(true);
    if (seated) expect(player.expected, `${player.name}: revoked bits our mask asked for`).toBe(gearOf(config).revokedUnlocks[side].length);
    expect(player.missingCount, `${player.name}: revoked bits the engine still grants`).toBe(0);
    expect(player.extraCount, `${player.name}: bits the engine holds cleared that we did not revoke`).toBe(0);
  }
  const bots = players.filter((player) => player.bot);
  const off = bots.filter((player) => player.missingCount > 0 || player.extraCount > 0).length;
  note(`engine unlocks: ${humans.map((player) => `${player.name} cleared ${player.cleared}/${player.bits}`).join(", ")}; ${bots.length} bots, ${off} differ from their mask`);
}

/** Checks the host server masked each side's players with that side's revoked unlocks (plugin GC_UNLOCK_MASK lines). */
function expectServerMasks(campaign: Campaign, hostMark: number, config: MatchConfig): void {
  const text = campaign.hostRig.logText().slice(hostMark);
  for (const side of ["a", "b"] as const) {
    const line = `GC_UNLOCK_MASK side=${side} revoked=${gearOf(config).revokedUnlocks[side].length} ok=true`;
    expect(text.includes(line), `host server: ${line}`).toBe(true);
  }
}

/**
 * Checks every star card level our hook gave the joiner's game (`[GCStar] ... -> <level>`) is its side's level. The game
 * asks only when the player spawns, and the rigs' players stay on the spawn screen, so no answers is noted, not failed.
 */
function expectLevelQueries(campaign: Campaign, joinerMark: number, config: MatchConfig, team: number): void {
  const side = sideOf(config, team);
  const pattern = new RegExp(`\\[GCStar\\] \\S+ team=${team} flag=0 level -?\\d+ -> (-?\\d+)`, "g");
  const answers = [...campaign.joinerRig.logText().slice(joinerMark).matchAll(pattern)].map((match) => Number(match[1]));
  if (answers.length === 0) {
    note("the joiner's game asked for no star card level (no spawn); the applied level comes from the dump only");
    return;
  }
  expect(new Set(answers), "the joiner's star card level answers").toEqual(new Set([gearOf(config).starLevels[side]]));
}

/** Per side, item to count. */
type SideCounts = Record<"a" | "b", Record<string, number>>;

/** The side's own stock: humans' pool and bots' quota per item, from that side's view. */
type StockCounts = { pool: Record<string, number>; bots: Record<string, number> };

/** One side's stock as its own view shows it. */
function stockOf(view: CampaignView, side: "a" | "b"): StockCounts {
  const pool = Object.fromEntries(view.stock[side]?.pool ?? []);
  const bots: Record<string, number> = {};
  for (const row of view.shop?.items ?? []) {
    if (row.kind === "unit" && row.botOwned !== undefined) bots[row.id] = row.botOwned;
  }
  return { pool, bots };
}

/** Counts `pattern`'s matches in `text` per side (group 2) and item (group 1). */
function countBySide(text: string, pattern: RegExp): SideCounts {
  const counts: SideCounts = { a: {}, b: {} };
  for (const match of text.matchAll(pattern)) {
    const side = match[2] as "a" | "b";
    counts[side][match[1]] = (counts[side][match[1]] ?? 0) + 1;
  }
  return counts;
}

/** What the host's plugin logged about bot reinforcements in one battle: quota spawns, recorded deaths, and the use it
 * reported to gc-master at the end. */
type BotLedger = { spawns: SideCounts; deaths: SideCounts; overQuota: string[]; used: { stock: SideCounts; bots: SideCounts } };

/** Reads the bot ledger lines from the host's log after `hostMark`. */
function readBotLedger(campaign: Campaign, hostMark: number): BotLedger {
  const text = withoutDoubledLines(campaign.hostRig.logText().slice(hostMark));
  const spawns = countBySide(text, /gc-conquest: bot spawn consumed (\S+) side=(a|b) left=-?\d+ pool=bots/g);
  const deaths = countBySide(text, /gc-conquest: kit death (\S+) side=(a|b) bot=true pool=bots/g);
  const end = /gc-conquest: match end used=(\{.*\})\s*$/m.exec(text);
  if (!end) throw new Error("The host's plugin logged no match-end use line");
  // The plugin logs a limited kit that spawned with nothing left in its ledger (a leaked limit).
  const overQuota = [...text.matchAll(/gc-conquest: kit spawn over quota (\S+ side=(?:a|b) bot=\w+)/g)].map((match) => match[1]);
  return { spawns, deaths, overQuota, used: JSON.parse(end[1]) as BotLedger["used"] };
}

/** Checks the bots' reported quota use is their reinforcements that died, capped at the ones that spawned (a spawn
 * alive at the round's end is not spent; whether one survives is up to the battle, so that count is only noted). */
function expectBotUseOnDeathOnly(ledger: BotLedger): void {
  let spawned = 0;
  let survived = 0;
  for (const side of ["a", "b"] as const) {
    const items = new Set([...Object.keys(ledger.spawns[side]), ...Object.keys(ledger.deaths[side]), ...Object.keys(ledger.used.bots[side] ?? {})]);
    for (const item of items) {
      const spawns = ledger.spawns[side][item] ?? 0;
      const deaths = ledger.deaths[side][item] ?? 0;
      spawned += spawns;
      survived += Math.max(0, spawns - deaths);
      expect(ledger.used.bots[side]?.[item] ?? 0, `side ${side} bots' ${item} use (${spawns} spawned, ${deaths} died)`).toBe(Math.min(spawns, deaths));
    }
  }
  note(`bots took ${spawned} reinforcement kit(s); ${survived} spawn(s) were not ended by a death`);
  expect(spawned, "bots took a reinforcement kit from their quota").toBeGreaterThan(0);
}

/** Buys one unit for side A from the host's seat (side A's commander) so side A's bots have quota to spend. */
async function buyForSideA(campaign: Campaign, itemId: string): Promise<void> {
  const result = await campaign.host.commands.buyItem(itemId);
  if (result.isErr) throw new Error(`side A could not buy ${itemId}: ${JSON.stringify(result.error)}`);
  note(`side A buys unit ${itemId}: ok`);
  await waitFor(() => (Object.fromEntries(campaign.host.getSnapshot().view!.stock.a?.pool ?? [])[itemId] ?? 0) > 0, `side A's ${itemId} in its stock`, MINUTE);
}

/** Checks that no bot spawned a reinforcement kit for free (bp=0) during the opening 15 s of spawns, and when `requireAdoptTeam`
 * is set, that Kyber.dll adopted missing cross-era bot kits into that team's ServerKitLimitationEntity. */
function expectNoFreeOpeningBotSpecials(hostLog: string, requireAdoptTeam?: number): void {
  const kitLines = [...hostLog.matchAll(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\].*GC_KIT team=(\d+) player=(\S+) kit=(\S+) bp=(\d+)/gm)];
  if (kitLines.length === 0) return;
  const firstMs = Date.parse(kitLines[0][1].replace(" ", "T"));
  const freeOpening: string[] = [];
  for (const match of kitLines) {
    const atMs = Date.parse(match[1].replace(" ", "T"));
    if (atMs - firstMs > 15_000) break;
    const [, , team, player, kit, bp] = match;
    if (Number(bp) === 0 && /\/Specials\//i.test(kit) && /(-AP|_AP|_COOP_AI)$/i.test(kit)) {
      freeOpening.push(`team=${team} player=${player} kit=${kit} bp=${bp}`);
    }
  }
  expect(freeOpening, "no bot reinforcement spawned at bp=0 in the opening wave").toEqual([]);
  if (requireAdoptTeam !== undefined) {
    expect(hostLog.includes(`[GCKitLim] adopt bot kit team=${requireAdoptTeam} `), `host adopted missing bot kit(s) into team ${requireAdoptTeam} KitLimitation`).toBe(true);
  }
}

/** Checks each side's stock after the battle is its stock before less the use the plugin reported. */
function expectStockDebited(before: Record<"a" | "b", StockCounts>, after: Record<"a" | "b", StockCounts>, used: BotLedger["used"]): void {
  for (const side of ["a", "b"] as const) {
    for (const [kind, reported] of [["pool", used.stock[side] ?? {}], ["bots", used.bots[side] ?? {}]] as const) {
      for (const [item, count] of Object.entries(before[side][kind])) {
        const left = Math.max(0, count - (reported[item] ?? 0));
        expect(after[side][kind][item] ?? 0, `side ${side} ${kind === "pool" ? "stock" : "bot quota"} of ${item} after the battle`).toBe(left);
      }
    }
  }
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

// One campaign per era, in order; the rigs and their parked games carry over from one era to the next.
describe.skipIf(!enabled)("Campaign limits in live battles over Direct", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let shared: { hostRig: BattleRig; joinerRig: BattleRig } | undefined;

  beforeAll(async () => {
    shared = await startRigs(mkdtempSync(join(tmpdir(), "gc-limits-rigs-")), { ...GAME_ENV, GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT }, GAME_ENV);
    rigs.push(shared.hostRig, shared.joinerRig);
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  for (const era of ERAS.filter((entry) => PICKED.has(entry.id))) {
    it(`${era.id}: both games apply each side's limits (${era.factions.a} vs ${era.factions.b}, ${era.battle.map})`, { timeout: 60 * MINUTE }, async () => {
      if (!shared) throw new Error("The rigs did not start");
      const run = await openCampaign(
        {
          galaxy: { id: `headless-limits-${era.id}`, name: `Headless limits ${era.id}`, battle: era.battle },
          mods: era.bfplus ? BFPLUS_MODS : IOI_MODS,
          settings: { factions: era.factions, expandedMaps: era.expandedMaps, allowAiReinforcements: true, gameplay: { startingUnits: STARTING_UNITS } },
          rigs: shared,
        },
        { rigs, sessions, started: (master) => masters.push(master) },
      );
      let bought = "";
      const battle = await startBattle(run, async () => {
        if (era.buySideA) await buyForSideA(run, era.buySideA);
        if (era.bfplus) bought = await buyBfplusForSideB(run, era.factions.b);
        else await buyForSideB(run);
      });
      const config = readMatchConfig(run);
      const views = { a: run.host.getSnapshot().view!, b: run.joiner.getSnapshot().view! };
      if (era.bfplus) {
        note(`match config: teams ${JSON.stringify(config.teams)}, ${config.units.length} unit rows, gear limits sent: ${config.revokedUnlocks !== undefined}`);
        expectBfplusConfig(config, views, era.factions, bought);
      } else {
        note(`match config: teams ${JSON.stringify(config.teams)}, star levels ${JSON.stringify(config.starLevels)}, revoked a=${config.revokedUnlocks?.a.length} b=${config.revokedUnlocks?.b.length}`);
        expectConfigMatchesShop(config, views);
      }
      const stockBefore = { a: stockOf(run.host.getSnapshot().view!, "a"), b: stockOf(run.joiner.getSnapshot().view!, "b") };
      note(`bot quota before: a ${JSON.stringify(stockBefore.a.bots)}, b ${JSON.stringify(stockBefore.b.bots)}; bot budget ${JSON.stringify(config.botBudget)}`);
      await joinBattle(run, battle);
      await watchGames(run, DUMP_DELAY_MS, "the limits to settle");
      const joinerLimits = await dumpWhenStored(run, run.joinerRig, config);
      const hostDump = await dumpLimits(run, run.hostRig, true);
      const hostLimits = hostDump.client;
      note(`joiner applied: team ${joinerLimits.team}, levels ${joinerLimits.levels}, revoked ${joinerLimits.revoked.length} (${joinerLimits.revokedCards}/${joinerLimits.mappedCards} cards), ${joinerLimits.reinforcements.length} counts`);
      note(`host applied: team ${hostLimits.team}, levels ${hostLimits.levels}, revoked ${hostLimits.revoked.length} (${hostLimits.revokedCards}/${hostLimits.mappedCards} cards)`);
      // Both rigs sign in to one EA account, so the host's plugin cannot tell the two players apart and may seat both on
      // one team; each game is checked against the team it got, and the joiner's client only when the teams differ.
      const seated = joinerLimits.team !== hostLimits.team;
      expectClientApplied("host", hostLimits, config, sideOf(config, hostLimits.team));
      if (seated) expectClientApplied("joiner", joinerLimits, config, sideOf(config, joinerLimits.team));
      else note(`both games sit on team ${hostLimits.team} (one EA account on both rigs); the joiner's client limits are not checked`);
      if (era.bfplus) {
        expect(run.hostRig.logText().slice(battle.hostMark).includes("GC_UNLOCK_MASK"), "no unlock masks with Battlefront+").toBe(false);
        const bfplusKits = config.units.filter((unit) => bfplusItems(era.factions.a).includes(unit.itemId) || bfplusItems(era.factions.b).includes(unit.itemId)).flatMap((unit) => unit.assetNames);
        const counted = hostLimits.reinforcements.filter((entry) => bfplusKits.includes(entry.kit));
        note(`host game counts ${counted.length} of ${bfplusKits.length} Battlefront+ kits: ${JSON.stringify(counted.slice(0, 6))}`);
      } else {
        expectServerMasks(run, battle.hostMark, config);
        expectEngineUnlocks(hostDump.server, config, seated);
        if (seated) expectLevelQueries(run, battle.joinerMark, config, joinerLimits.team);
      }
      await waitForBattleEnd(run, battle.historyBefore);
      const ledger = readBotLedger(run, battle.hostMark);
      note(`plugin use: ${JSON.stringify(ledger.used)}; bot spawns ${JSON.stringify(ledger.spawns)}; deaths ${JSON.stringify(ledger.deaths)}`);
      if (era.bfplus) {
        const bfplus = new Set([...bfplusItems(era.factions.a), ...bfplusItems(era.factions.b)]);
        const taken = (["a", "b"] as const).flatMap((side) => Object.entries(ledger.spawns[side]).filter(([item]) => bfplus.has(item)));
        note(`bots took Battlefront+ kits from their quota: ${JSON.stringify(taken)}`);
        expect(taken.length, "bots took a Battlefront+ reinforcement from their quota").toBeGreaterThan(0);
      }
      expect(ledger.overQuota, "no limited kit spawned past its stock or bot quota").toEqual([]);
      expectNoFreeOpeningBotSpecials(run.hostRig.logText().slice(battle.hostMark), era.id === "empire-cis" ? 1 : undefined);
      expectBotUseOnDeathOnly(ledger);
      const stockAfter = { a: stockOf(run.host.getSnapshot().view!, "a"), b: stockOf(run.joiner.getSnapshot().view!, "b") };
      expectStockDebited(stockBefore, stockAfter, ledger.used);
      await leaveToMenu(run);
      await waitForHostAtMenu(run, battle.hostMark);
      await watchGames(run, SETTLE_MS, "games to settle after the battle");
      await masters.pop()?.stop();
    });
  }
});
