// Builds gc-master and the battle rig, then runs the live EOS relay test (client/src/net/EosRelay.live.test.ts).
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { clampFutureMtimes } from "./mtime.mjs";

const root = resolve(import.meta.dirname, "..", "..");
const clientDir = join(root, "client");
const tauriDir = join(clientDir, "src-tauri");

// Runs one command in `cwd` with the extra `env`; exits with its status when it fails.
function run(command, cwd, env = {}) {
  console.log(`[eos-relay] ${command}`);
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true, env: { ...process.env, ...env } });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// A source dated ahead of the clock makes cargo rebuild forever (or skip a needed rebuild).
for (const dir of [join(tauriDir, "src"), join(root, "server")]) {
  for (const path of clampFutureMtimes(dir)) console.log(`[eos-relay] reset future file time: ${path}`);
}
run("cargo build -p gc-master", root);
run("cargo build --example battle_rig", tauriDir);
run(`npx vitest run src/net/EosRelay.live.test.ts ${process.argv.slice(2).join(" ")}`, clientDir, { GC_LIVE_EOS: "1" });
