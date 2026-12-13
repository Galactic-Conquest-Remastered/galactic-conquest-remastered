// Turns a batch run (scripts/outcome/runs/<name>/matches.jsonl and logs/) into one CSV row per finished match: the
// setup's stock and bot tiers, the winner, scores, kills and lives left from the plugin's match-end body, every spawn
// and reinforcement spawn per side (from the batch's spawn summary), and each side's bot spawns, kit
// deaths and reported use per item from the kept Kyber log lines. It also writes runs/<name>/bp.json: each faction
// reinforcement's battle-point price on this map, read from the server's `[GCKitLim] values` line (the fit groups
// reinforcements by that price).
// Usage: node scripts/outcome/parse.mjs --run <name> [--out <file.csv>]  (default runs/<name>/matches.csv)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Reads `--name value`, or `fallback`. */
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const run = arg("--run", null);
if (!run) throw new Error("--run <name> is required");
const runDir = join(import.meta.dirname, "runs", run);
const out = arg("--out", join(runDir, "matches.csv"));

/** The dev match config seats side a on team 1 and side b on team 2. */
const SIDE_OF_TEAM = { 1: "a", 2: "b" };

/** A per-team value from the end body, which encodes team tables as an array or as a "1"/"2"-keyed object. */
function teamValue(table, team) {
  if (Array.isArray(table)) return table[team - 1] ?? 0;
  return table?.[team] ?? table?.[String(team)] ?? 0;
}

/** `text` with each run of identical adjacent lines kept once (some launches log every line twice). */
function withoutDoubledLines(text) {
  return text.split(/\r?\n/).filter((line, index, lines) => index === 0 || line !== lines[index - 1]);
}

/** Bot spawns, bot kit deaths and over-quota spawns per side and item in one match's kept log lines. */
function logCounts(lines) {
  const counts = { spawns: { a: {}, b: {} }, deaths: { a: {}, b: {} }, overQuota: 0 };
  for (const line of lines) {
    const spawn = /gc-conquest: bot spawn consumed (\S+) side=(a|b) /.exec(line);
    if (spawn) counts.spawns[spawn[2]][spawn[1]] = (counts.spawns[spawn[2]][spawn[1]] ?? 0) + 1;
    const death = /gc-conquest: kit death (\S+) side=(a|b) bot=true/.exec(line);
    if (death) counts.deaths[death[2]][death[1]] = (counts.deaths[death[2]][death[1]] ?? 0) + 1;
    if (line.includes("gc-conquest: kit spawn over quota")) counts.overQuota += 1;
  }
  return counts;
}

const root = resolve(import.meta.dirname, "..", "..");

/** Kit asset path per kit id (both the Identifier and the Gameplay Identifier), from content/factions/gc-kit-ids.txt. */
function kitPaths() {
  const paths = new Map();
  for (const line of readFileSync(join(root, "content", "factions", "gc-kit-ids.txt"), "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [path, ...ids] = line.trim().split(/\s+/);
    for (const id of ids) paths.set(Number.parseInt(id, 16), path);
  }
  return paths;
}

/** Battle-point price per kit path from the `[GCKitLim] values` lines in `lines` (the first price seen per kit). */
function kitPrices(lines, paths) {
  const prices = new Map();
  for (const line of lines.filter((entry) => entry.includes("[GCKitLim] values"))) {
    for (const match of line.matchAll(/kit=(0x[0-9a-f]+)[^\]]*price=(\d+)/g)) {
      const path = paths.get(Number.parseInt(match[1], 16));
      if (path && !prices.has(path)) prices.set(path, Number(match[2]));
    }
  }
  return prices;
}

/** Each reinforcement of `factions` with its kits' battle-point price (the highest of its kits that the log priced). */
function reinforcementPrices(factions, prices) {
  const out = {};
  for (const faction of factions) {
    const def = JSON.parse(readFileSync(join(root, "content", "factions", `${faction}.faction.json`), "utf8"));
    for (const item of def.items.filter((entry) => entry.category === "reinforcements")) {
      const priced = (item.kyber?.kits ?? []).map((kit) => prices.get(kit)).filter((price) => typeof price === "number" && price > 0);
      if (priced.length > 0) out[item.id] = Math.max(...priced);
    }
  }
  return out;
}

const plan = JSON.parse(readFileSync(join(runDir, "plan.json"), "utf8"));
/** Kills a Blast team needs to win; with it each team's kills give the other team's lives left. */
const killTarget = plan.killTarget ?? 100;
const rows = readFileSync(join(runDir, "matches.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const finished = rows.filter((row) => row.end);
// Every item any setup stocks gets its own stock, spawn, death and use columns, per side.
const items = { a: new Set(), b: new Set() };
for (const row of finished) {
  for (const item of Object.keys(row.stockA)) items.a.add(item);
  for (const item of Object.keys(row.stockB)) items.b.add(item);
}
const itemColumns = (side) => [...items[side]].sort().flatMap((item) => [`stock_${side}_${item}`, `spawns_${side}_${item}`, `deaths_${side}_${item}`, `used_${side}_${item}`]);
const header = [
  "setup", "index", "timescale", "winner_side", "tie", "declared_side", "winner_source", "score_a", "score_b", "kills_a", "kills_b", "lives_left_a", "lives_left_b", "duration_s",
  "spawns_a", "spawns_b", "reinforcement_spawns_a", "reinforcement_spawns_b",
  "gun_a", "att_a", "rank_a", "gun_b", "att_b", "rank_b", "bot_spawns_a", "bot_spawns_b", "over_quota",
  ...itemColumns("a"), ...itemColumns("b"),
];

/** The side with more kills in `end`, or null on equal kills. */
function killWinner(end) {
  const a = teamValue(end.teamKills, 1);
  const b = teamValue(end.teamKills, 2);
  return a === b ? null : a > b ? "a" : "b";
}

const lines = [header.join(",")];
for (const row of finished) {
  const logPath = join(runDir, "logs", `${row.setup}-${row.index}.log`);
  const counts = logCounts(existsSync(logPath) ? withoutDoubledLines(readFileSync(logPath, "utf8")) : []);
  const end = row.end;
  const used = { a: end.reinforcementsUsed?.a ?? {}, b: end.reinforcementsUsed?.b ?? {} };
  const botUsed = { a: end.botReinforcementsUsed?.a ?? {}, b: end.botReinforcementsUsed?.b ?? {} };
  const stock = { a: row.stockA, b: row.stockB };
  const total = (table) => Object.values(table).reduce((sum, n) => sum + n, 0);
  const itemValues = (side) =>
    [...items[side]].sort().flatMap((item) => [
      stock[side][item] ?? 0,
      counts.spawns[side][item] ?? 0,
      counts.deaths[side][item] ?? 0,
      (used[side][item] ?? 0) + (botUsed[side][item] ?? 0),
    ]);
  const values = [
    // The winner is the side with more kills (Blast is won on kills; equal kills tie); the plugin's own result is kept beside it.
    row.setup, row.index, row.timescale, killWinner(end) ?? "", killWinner(end) === null ? 1 : 0,
    end.tie ? "tie" : (SIDE_OF_TEAM[end.winnerTeam] ?? ""), end.winnerSource ?? "",
    teamValue(end.teamScore, 1), teamValue(end.teamScore, 2), teamValue(end.teamKills, 1), teamValue(end.teamKills, 2),
    // A Blast team's lives left: the kill target less the kills the other team scored.
    Math.max(0, killTarget - teamValue(end.teamKills, 2)), Math.max(0, killTarget - teamValue(end.teamKills, 1)), end.durationSeconds ?? "",
    row.spawns?.a.all ?? "", row.spawns?.b.all ?? "", row.spawns?.a.reinforcements ?? "", row.spawns?.b.reinforcements ?? "",
    ...row.tiersA, ...row.tiersB, total(counts.spawns.a), total(counts.spawns.b), counts.overQuota,
    ...itemValues("a"), ...itemValues("b"),
  ];
  lines.push(values.join(","));
}
writeFileSync(out, `${lines.join("\n")}\n`);

const paths = kitPaths();
const prices = new Map();
for (const row of finished) {
  const logPath = join(runDir, "logs", `${row.setup}-${row.index}.log`);
  if (!existsSync(logPath)) continue;
  for (const [kit, price] of kitPrices(readFileSync(logPath, "utf8").split(/\r?\n/), paths)) if (!prices.has(kit)) prices.set(kit, price);
}
const bp = reinforcementPrices([plan.factions.a, plan.factions.b], prices);
writeFileSync(join(runDir, "bp.json"), `${JSON.stringify(bp, null, 2)}\n`);
console.log(`battle-point prices of ${Object.keys(bp).length} reinforcements -> ${join(runDir, "bp.json")}: ${JSON.stringify(bp)}`);
console.log(`${finished.length} finished of ${rows.length} recorded matches -> ${out}`);
