// Builds gc-master and the battle rig, then runs a live headless two-PC battle test: client/src/net/HeadlessBattle.live.test.ts,
// or with `--suite limits` first, client/src/net/BattleLimits.live.test.ts (`--suite faults`: JoinFaults.live.test.ts, `--suite eos-battle`: EosBattle.live.test.ts, `--suite after-battle`: AfterBattle.live.test.ts, `--suite lag`: KyberLag.live.test.ts, `--suite sample`: GameUpdateSample.live.test.ts).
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
run("cargo build -p gc-master", root);
run("cargo build --example battle_rig", tauriDir);
// The test file each suite runs.
const SUITES = {
  battle: "src/net/HeadlessBattle.live.test.ts",
  limits: "src/net/BattleLimits.live.test.ts",
  faults: "src/net/JoinFaults.live.test.ts",
  "eos-battle": "src/net/EosBattle.live.test.ts",
  "after-battle": "src/net/AfterBattle.live.test.ts",
  lag: "src/net/KyberLag.live.test.ts",
  sample: "src/net/GameUpdateSample.live.test.ts",
};
const args = process.argv.slice(2);
const suite = args[0] === "--suite" ? args.splice(0, 2)[1] : "battle";
if (!SUITES[suite]) {
  console.error(`[headless-battle] unknown suite ${suite}; known: ${Object.keys(SUITES).join(", ")}`);
  process.exit(1);
}
run(`npx vitest run ${SUITES[suite]} ${args.join(" ")}`, clientDir, { GC_LIVE_BATTLE: "1" });
