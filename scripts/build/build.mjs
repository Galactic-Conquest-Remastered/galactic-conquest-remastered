// Master build script: prebuild staging -> backend (gc-master) -> frontend (-> optional Tauri bundle or the installer).
//   node scripts/build/build.mjs                  stage, build gc-master and the frontend
//   node scripts/build/build.mjs --with-tauri     also bundle the desktop app with Tauri's default targets
//   node scripts/build/build.mjs --installer      build the Windows setup .exe (NSIS) with Kyber and the licenses inside
//   node scripts/build/build.mjs --installer --check   only run the installer preflight checks
//   node scripts/build/build.mjs --installer --reuse-server   skip rebuilding gc-master (a check build, never a release)
//   node scripts/build/build.mjs --installer --skip-kyber     ship the Kyber.dll and Kyber CLI already built
// The installer build fails if any program it ships holds the Windows user name.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { portableRustflags } from "./portable-rustflags.mjs";
import { buildKyberDll, KYBER_DLL } from "./build-kyber-dll.mjs";
import { assertNoUserName } from "./user-name-check.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAURI = join(ROOT, "client", "src-tauri");
const args = new Set(process.argv.slice(2));
const installer = args.has("--installer");
const withTauri = args.has("--with-tauri") || installer;

// Environment for compiling programs that ship.
const RELEASE_ENV = { ...process.env, CARGO_ENCODED_RUSTFLAGS: portableRustflags() };

// Runs one build step from the repo root and stops the build when it fails.
function run(cmd, cmdArgs, label, env = process.env) {
  console.log(`\n=== ${label} ===`);
  const res = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    throw new Error(`Step failed (${label}) with exit code ${res.status ?? 1}`);
  }
}

// Hex SHA-256 of a file.
function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// Fails the installer build when something it must ship is missing; warns about what only weakens it.
function installerPreflight() {
  console.log("\n=== Installer preflight ===");
  const needed = [
    "LICENSE",
    "THIRD-PARTY-NOTICES.md",
    "client/src-tauri/licenses/EULA.txt",
    "client/src-tauri/licenses/GPL-3.0.txt",
    "client/src-tauri/licenses/OFL-1.1.txt",
    "client/src-tauri/licenses/UnRAR.txt",
    "client/src-tauri/licenses/dependencies.txt",
    "third_party/Kyber/Launcher/third_party/libs/UnRAR.dll",
  ];
  const missing = needed.filter((file) => !existsSync(join(ROOT, file)));
  if (missing.length > 0) throw new Error(`Missing files the installer ships:\n- ${missing.join("\n- ")}`);
  // A release must not ship a gap or a placeholder picture.
  run("node", ["scripts/build/placeholders.mjs", "release-check"], "Check that every asset is a real file");
  // Staging fails here, before any compiling, when Kyber's CLI or our Kyber.dll is missing.
  run("node", ["scripts/build/prebuild.mjs", "--require-kyber", "--require-music"], "Stage mods, content, EOS, Kyber and music (Kyber and music required)");
  // A GPL-family dependency next to the EOS SDK is not allowed, and a stale list means the notices are out of date.
  run("node", ["scripts/build/gen-notices.mjs", "--check"], "Check the dependency license list");
  if (!existsSync(join(TAURI, "resources", "eos", "EOSSDK-Win64-Shipping.dll"))) {
    console.warn("WARNING: the EOS SDK DLL is not staged (set EOS_SDK_DIR in .env); this installer will have EOS off.");
  }
  const env = existsSync(join(ROOT, ".env")) ? readFileSync(join(ROOT, ".env"), "utf8") : "";
  if (!/^\s*EOS_CLIENT_ID\s*=\s*\S+/m.test(env)) {
    console.warn("WARNING: EOS credentials are not in .env; this installer will have EOS off.");
  }
}

// The finished setup program(s) under the NSIS bundle folder.
function builtInstallers() {
  const dir = join(TAURI, "target", "release", "bundle", "nsis");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".exe"))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

if (installer && !args.has("--check") && !args.has("--skip-kyber")) {
  buildKyberDll();
  run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/build/build-kyber-cli.ps1"], "Build the Kyber CLI");
  // Staging takes the DLL just built, not whatever KYBER_DLL in .env names.
  process.env.KYBER_DLL = KYBER_DLL;
}
if (installer) installerPreflight();
if (installer && args.has("--check")) {
  console.log("\nInstaller preflight passed.");
  process.exit(0);
}

if (!installer) {
  run("node", ["scripts/build/prebuild.mjs"], "Prebuild staging (EraLock mods + static server assets)");
}
if (args.has("--reuse-server")) {
  // For checking the installer while the server code is mid-edit: ships the release gc-master already built.
  const exe = join(ROOT, "target", "release", process.platform === "win32" ? "gc-master.exe" : "gc-master");
  if (!existsSync(exe)) throw new Error(`--reuse-server needs an existing ${exe}`);
  console.warn(`\nWARNING: not rebuilding gc-master; shipping the one built ${statSync(exe).mtime.toISOString()}. Do not release this build.`);
} else {
  run("cargo", ["build", "--release", "-p", "gc-master"], "Build backend (gc-master)", RELEASE_ENV);
}
run("node", ["scripts/build/prebuild.mjs", "--post-server"], "Copy gc-master -> Tauri resources");

if (installer) {
  assertNoUserName([join(TAURI, "resources")], "the staged installer resources");
  // Tauri builds the frontend itself (beforeBuildCommand), then bundles the setup program.
  run("npm", ["--prefix", "client", "run", "tauri", "build", "--", "--bundles", "nsis"], "Bundle the installer (Tauri, NSIS)", RELEASE_ENV);
  assertNoUserName([join(TAURI, "target", "release", "client.exe")], "client.exe");
  const [latest] = builtInstallers();
  if (!latest) throw new Error("Tauri finished but no setup .exe was found under client/src-tauri/target/release/bundle/nsis");
  const megabytes = (statSync(latest).size / (1024 * 1024)).toFixed(1);
  console.log(`\nInstaller: ${latest}\nSize: ${megabytes} MB\nSHA-256: ${sha256(latest)}`);
} else {
  run("npm", ["--prefix", "client", "run", "build"], "Build frontend (client)");
  if (withTauri) {
    run("npm", ["--prefix", "client", "run", "tauri", "build"], "Bundle desktop app (Tauri)", RELEASE_ENV);
  }
}

console.log("\n=== Master build complete ===");
