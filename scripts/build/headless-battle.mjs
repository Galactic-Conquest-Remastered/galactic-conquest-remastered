// Builds gc-master and the battle rig, then runs a live headless two-PC battle test: client/src/net/HeadlessBattle.live.test.ts,
// or with `--suite limits` first, client/src/net/BattleLimits.live.test.ts (`--suite faults`: JoinFaults.live.test.ts, `--suite eos-battle`: EosBattle.live.test.ts, `--suite after-battle`: AfterBattle.live.test.ts, `--suite lag`: KyberLag.live.test.ts, `--suite sample`: GameUpdateSample.live.test.ts, `--suite ai-side`: AiSide.live.test.ts, `--suite own-mods`: HostOwnMods.live.test.ts, `--suite coop`: CoopBattle.live.test.ts, `--suite shop-off`: ShopOffBots.live.test.ts, `--suite unlock-bots`: UnlockBots.live.test.ts).
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { clampFutureMtimes } from "./mtime.mjs";

const root = resolve(import.meta.dirname, "..", "..");
const clientDir = join(root, "client");
const tauriDir = join(clientDir, "src-tauri");

// Runs one command in `cwd` with the extra `env`; exits with its status when it fails.
function run(command, cwd, env = {}) {
  console.log(`[headless-battle] ${command}`);
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true, env: { ...process.env, ...env } });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// A source or resource dated ahead of the clock makes cargo rebuild forever (or skip a needed rebuild).
for (const dir of [join(tauriDir, "src"), join(tauriDir, "resources"), join(clientDir, "game-assets"), join(root, "server")]) {
  for (const path of clampFutureMtimes(dir)) console.log(`[headless-battle] reset future file time: ${path}`);
}
// gc-master builds into its own target dir: a running dev app holds target/debug/gc-master.exe, which cargo can't replace.
const E2E_TARGET = join(root, "target", "e2e");
const gcMasterBin = join(E2E_TARGET, "debug", process.platform === "win32" ? "gc-master.exe" : "gc-master");
run(`cargo build -p gc-master --target-dir "${E2E_TARGET}"`, root);
run("cargo build --example battle_rig", tauriDir);
// The test file each suite runs, and the extra env it runs with.
const SUITES = {
  battle: { file: "src/net/HeadlessBattle.live.test.ts" },
  limits: { file: "src/net/BattleLimits.live.test.ts" },
  faults: { file: "src/net/JoinFaults.live.test.ts" },
  "eos-battle": { file: "src/net/EosBattle.live.test.ts" },
  "after-battle": { file: "src/net/AfterBattle.live.test.ts" },
  lag: { file: "src/net/KyberLag.live.test.ts" },
  sample: { file: "src/net/GameUpdateSample.live.test.ts" },
  // Singleplayer: gc-master's AI fast-forwarded to a turn, then its bots checked against its stock in one live battle.
  "ai-side": { file: "src/net/AiSide.live.test.ts" },
  preround: { file: "src/net/Preround.live.test.ts" },
  "own-mods": { file: "src/net/HostOwnMods.live.test.ts" },
  // Co-op: both PCs on one team against gc-master's AI, bots matching the team, and surrender for a lone commander only.
  coop: { file: "src/net/CoopBattle.live.test.ts" },
  // Shop off: bots on both teams must still take reinforcements.
  "shop-off": { file: "src/net/ShopOffBots.live.test.ts" },
  // Permanent unlock: bots spawn only what their side unlocked, one bot hero at a time beside players.
  "unlock-bots": { file: "src/net/UnlockBots.live.test.ts" },
};
const args = process.argv.slice(2);
const suite = args[0] === "--suite" ? args.splice(0, 2)[1] : "battle";
if (!SUITES[suite]) {
  console.error(`[headless-battle] unknown suite ${suite}; known: ${Object.keys(SUITES).join(", ")}`);
  process.exit(1);
}
const { file, env = {} } = SUITES[suite];
run(`npx vitest run ${file} ${args.join(" ")}`, clientDir, { GC_LIVE_BATTLE: "1", GC_MASTER_BIN: process.env.GC_MASTER_BIN ?? gcMasterBin, ...env });
