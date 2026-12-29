// Runs all-bot battles for the battle-outcome model: each setup in setups.json is played round-robin through
// scripts/scratch/dev-battle.mjs until it has --matches results, recording the plugin's match-end body and its log lines.
// Usage: node scripts/outcome/batch.mjs [--matches 30] [--timescale 8] [--bot-bp-rate 4] [--bot-aim 3] [--run <name>] [--only id,id] [--setups <file>]
// Results go to scripts/outcome/runs/<name>/ (matches.jsonl, logs/); a rerun with the same --run resumes where it stopped.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
/** Reads `--name value`, or `fallback`. */
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const MATCHES = Number.parseInt(arg("--matches", "30"), 10);
const TIMESCALE = arg("--timescale", "8");
/** How many times their normal battle points bots earn (the plugin's GC_BOT_BP_RATE dev knob). */
const BOT_BP_RATE = arg("--bot-bp-rate", "4");
/** Bot aim noise, as the campaign's bot aim setting sends it (0 never misses, 5 is the unmodded game). */
const BOT_AIM = Number(arg("--bot-aim", "3"));
const RUN = arg("--run", new Date().toISOString().slice(0, 10));
const ONLY = new Set(arg("--only", "").split(",").filter(Boolean));
const plan = JSON.parse(readFileSync(resolve(arg("--setups", join(import.meta.dirname, "setups.json"))), "utf8"));
/** The port the dev match config tells the plugin to post its events to (dev-battle.mjs `ingestPort`). */
const INGEST_PORT = 47999;
/** Longest a match may take from launch to its match-end event, loading included. */
const MATCH_TIMEOUT_MS = 30 * 60_000;
/** Consecutive failed matches after which the batch stops, since something is broken rather than unlucky. */
const MAX_FAILURES_IN_A_ROW = 3;
/** Our Kyber.dll (kit limits, bot reinforcement control, `[GCKitLim]` prices); without it kyber_cli injects Kyber's stock module. */
const MODULE_PATH = process.env.GC_MODULE_PATH ?? join(process.env.ProgramData ?? "C:\\ProgramData", "GalacticConquest", "KyberModule");
/** Kyber's log folder; the game writes one kyber_<date>.log per day. */
const KYBER_LOGS = join(process.env.APPDATA, "ArmchairDevelopers", "Kyber", "Logs");
/** Plugin, test-switch and kit-price (`[GCKitLim] values`) lines the parser reads, kept from each match's slice of the Kyber log. */
const KEPT_LINE = /gc-conquest:|GC_KIT|GC_DEATH|GameTime\.TimeScale|GC_BLAST_SCORE_LIMIT|\[GCKitLim\] values|AutoPlayers\.(SpecialSpawnProbability|AimNoiseScale)|Round outcome declared|bot limits/;

const runDir = join(import.meta.dirname, "runs", RUN);
const logsDir = join(runDir, "logs");
mkdirSync(logsDir, { recursive: true });
const resultsFile = join(runDir, "matches.jsonl");
writeFileSync(join(runDir, "plan.json"), JSON.stringify({ ...plan, timescale: TIMESCALE, botBpRate: Number(BOT_BP_RATE), botAim: BOT_AIM, singleplayer: true, matches: MATCHES }, null, 2));

/** Prints a timestamped line. */
const note = (message) => console.log(`[outcome ${new Date().toISOString().slice(11, 19)}] ${message}`);

/** Matches already recorded per setup (failed ones do not count). */
function doneCounts() {
  const counts = {};
  if (!existsSync(resultsFile)) return counts;
  for (const line of readFileSync(resultsFile, "utf8").split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.end) counts[row.setup] = (counts[row.setup] ?? 0) + 1;
  }
  return counts;
}

/** Kills every Battlefront and kyber_cli process and waits until none is left. */
function killGames() {
  const names = "starwarsbattlefrontii,kyber_starwarsbattlefrontii,kyber_cli";
  spawnSync("powershell", ["-NoProfile", "-Command", `Get-Process ${names} -ErrorAction SilentlyContinue | Stop-Process -Force`]);
  for (let i = 0; i < 60; i++) {
    const left = spawnSync("powershell", ["-NoProfile", "-Command", `@(Get-Process ${names} -ErrorAction SilentlyContinue).Count`], { encoding: "utf8" });
    if (left.stdout.trim() === "0") return;
    spawnSync("powershell", ["-NoProfile", "-Command", "Start-Sleep -Seconds 1"]);
  }
  throw new Error("A Battlefront process would not exit");
}

/** Where every Kyber log stands now: file name to size. */
function logMarks() {
  const marks = {};
  for (const name of readdirSync(KYBER_LOGS).filter((n) => n.endsWith(".log"))) marks[name] = statSync(join(KYBER_LOGS, name)).size;
  return marks;
}

/** The Kyber log text written since `marks` (a day's file rolling over at midnight included). */
function logSince(marks) {
  let text = "";
  for (const name of readdirSync(KYBER_LOGS).filter((n) => n.endsWith(".log")).sort()) {
    const path = join(KYBER_LOGS, name);
    const from = marks[name] ?? 0;
    const size = statSync(path).size;
    if (size <= from) continue;
    const buffer = Buffer.alloc(size - from);
    const fd = openSync(path, "r");
    readSync(fd, buffer, 0, buffer.length, from);
    closeSync(fd);
    text += buffer.toString("utf8");
  }
  return text;
}

/** Reinforcement kit paths per side, from the plan's factions, to tell a reinforcement spawn from a trooper one. */
const reinforcementKits = Object.fromEntries(
  ["a", "b"].map((side) => {
    const def = JSON.parse(readFileSync(join(root, "content", "factions", `${plan.factions[side]}.faction.json`), "utf8"));
    return [side, new Set(def.items.filter((item) => item.category === "reinforcements").flatMap((item) => item.kyber?.kits ?? []))];
  }),
);

/** Spawns per team in a match's kept log lines (`GC_KIT team=<n> ... kit=<path>`): all, and those of a reinforcement kit. */
function spawnSummary(text) {
  const summary = { a: { all: 0, reinforcements: 0 }, b: { all: 0, reinforcements: 0 } };
  for (const match of text.matchAll(/GC_KIT team=(1|2) player=.*? kit=(\S+)/g)) {
    const side = match[1] === "1" ? "a" : "b";
    summary[side].all += 1;
    if (reinforcementKits[side].has(match[2])) summary[side].reinforcements += 1;
  }
  return summary;
}

/**
 * dev-battle.mjs arguments for `setup`: every unit at 0 except its stock, both sides' bot tiers, bot-filled teams, run as
 * a singleplayer campaign battle (bots take reinforcements at the singleplayer spawn chance; the idle host is side a's
 * roster player, so side a's bots spend their bot quota, which the stock fills too) with the plan's bot aim and alive caps.
 */
function devBattleArgs(setup) {
  const stock = (entries) => Object.entries(entries ?? {}).map(([item, n]) => `${item}=${n}`).join(",");
  const mods = plan.mods.flatMap((mod) => ["--mod", mod.replace("%LOCALAPPDATA%", process.env.LOCALAPPDATA)]);
  return [
    join(root, "scripts", "scratch", "dev-battle.mjs"),
    "--map", plan.map, "--mode", plan.mode,
    "--faction-a", plan.factions.a, "--faction-b", plan.factions.b,
    "--bots", "--allow-ai-reinforcements", "--singleplayer", "--bot-aim", String(BOT_AIM),
    ...(plan.botCaps ? ["--bot-caps", plan.botCaps.join(",")] : []),
    "--stock-a", stock(setup.stockA), "--stock-b", stock(setup.stockB),
    "--bot-tiers-a", (setup.tiersA ?? [0, 0, 0]).join(","), "--bot-tiers-b", (setup.tiersB ?? [0, 0, 0]).join(","),
    ...mods,
  ];
}

/** Waiters for the next match-end or match-abort event the plugin posts. */
let waiting = null;
const ingest = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    try {
      const event = JSON.parse(body);
      if ((event.kind === "match-end" || event.kind === "match-abort") && waiting) waiting(event);
    } catch {
      note(`ingest: unreadable body (${body.length} bytes)`);
    }
  });
});
await new Promise((done) => ingest.listen(INGEST_PORT, "127.0.0.1", done));

/** Plays one match of `setup`; returns the recorded row. */
async function playMatch(setup, index) {
  killGames();
  const marks = logMarks();
  const started = Date.now();
  const out = openSync(join(logsDir, `${setup.id}-${index}.devbattle.txt`), "w");
  // GC_DEV turns on the plugin's dev knobs: bots earn BOT_BP_RATE times their battle points, so they reach reinforcement
  // prices mid-match. It also tops up the idle host's battle points and forces windowed mode, neither of which changes a bot match.
  const env = { ...process.env, GC_TIMESCALE: TIMESCALE, GC_MODULE_PATH: MODULE_PATH, GC_DEV: "1", GC_BOT_BP_RATE: BOT_BP_RATE };
  const child = spawn(process.execPath, devBattleArgs(setup), { cwd: root, stdio: ["ignore", out, out], env });
  let settled = false;
  const event = await new Promise((done) => {
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(value);
    };
    const timer = setTimeout(() => finish(null), MATCH_TIMEOUT_MS);
    waiting = finish;
    child.once("exit", (code) => {
      if (settled) return;
      note(`dev-battle exited ${code} before a match-end event`);
      // kyber_cli exits with the game; a match-end posted just before still wins the race.
      setTimeout(() => finish(null), 5_000).unref();
    });
  });
  waiting = null;
  const log = logSince(marks);
  child.kill();
  killGames();
  closeSync(out);
  // The plugin re-sends its AutoPlayers settings every second: keep the first line of each.
  const seenSettings = new Set();
  const firstSetting = (line) => {
    const setting = /AutoPlayers\.\S+ \S+/.exec(line)?.[0];
    if (!setting) return true;
    if (seenSettings.has(setting)) return false;
    seenSettings.add(setting);
    return true;
  };
  const kept = log.split(/\r?\n/).filter((line) => KEPT_LINE.test(line) && firstSetting(line)).join("\n");
  writeFileSync(join(logsDir, `${setup.id}-${index}.log`), kept);
  const injected = /Injecting Kyber from (.+?)\.\.\./.exec(readFileSync(join(logsDir, `${setup.id}-${index}.devbattle.txt`), "utf8"))?.[1] ?? "";
  const ours = injected.toLowerCase().startsWith(MODULE_PATH.toLowerCase());
  const row = { setup: setup.id, index, timescale: Number(TIMESCALE), botBpRate: Number(BOT_BP_RATE), startedAt: new Date(started).toISOString(), wallSeconds: Math.round((Date.now() - started) / 1000), stockA: setup.stockA ?? {}, stockB: setup.stockB ?? {}, tiersA: setup.tiersA ?? [0, 0, 0], tiersB: setup.tiersB ?? [0, 0, 0] };
  if (!ours) return { ...row, error: `not our Kyber module: injected ${injected || "(no injection line)"}` };
  if (event?.kind === "match-end") return { ...row, end: event, spawns: spawnSummary(kept) };
  return { ...row, error: event ? `match-abort ${event.reason}` : "no match-end event" };
}

const setups = plan.setups.filter((setup) => ONLY.size === 0 || ONLY.has(setup.id));
note(`run ${RUN}: ${setups.length} setups x ${MATCHES} matches at ${TIMESCALE}x; results ${resultsFile}`);
let failures = 0;
try {
  for (;;) {
    const counts = doneCounts();
    // Round-robin: the setup with the fewest results goes next, so a stopped run is balanced across setups.
    const next = setups.filter((setup) => (counts[setup.id] ?? 0) < MATCHES).sort((x, y) => (counts[x.id] ?? 0) - (counts[y.id] ?? 0))[0];
    if (!next) break;
    const index = (counts[next.id] ?? 0) + 1;
    note(`${next.id} match ${index}/${MATCHES}`);
    const row = await playMatch(next, index);
    appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
    if (row.end) {
      failures = 0;
      const { a, b } = row.spawns;
      note(`${next.id} #${index}: winner team ${row.end.winnerTeam} (${row.end.winnerSource}), kills ${JSON.stringify(row.end.teamKills)}, ${Math.round(row.end.durationSeconds)}s game time, ${row.wallSeconds}s wall; reinforcement spawns a ${a.reinforcements}/${a.all}, b ${b.reinforcements}/${b.all}`);
    } else {
      failures += 1;
      note(`${next.id} #${index} failed: ${row.error}`);
      if (failures >= MAX_FAILURES_IN_A_ROW) throw new Error(`${failures} matches in a row failed; stopping`);
    }
  }
  note("all setups done");
} finally {
  killGames();
  ingest.close();
}
