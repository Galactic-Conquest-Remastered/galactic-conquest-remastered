// Prebuild staging script: validates and stages bundled EraLock .fbmod files, the content gc-master loads, and checks the music folder.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, rmSync, closeSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KYBER_DLL } from "./build-kyber-dll.mjs";
import { clampFutureMtimes } from "./mtime.mjs";

const FBMOD_MAGIC = 0x01005954534f5246n;
const FBMOD_PROFILE = "starwarsbattlefrontii";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const MANIFEST_PATH = join(ROOT, "client", "src", "shared", "mods", "eralock-manifest.json");
// Shipped .fbmod sources; GC_BUNDLED_MODS_DIR points a build at another folder (for example older copies while one is being rebuilt).
const SOURCE_MODS_DIR = process.env.GC_BUNDLED_MODS_DIR ? resolve(process.env.GC_BUNDLED_MODS_DIR) : join(ROOT, "mods", "frosty");
const TAURI_MODS_DIR = join(ROOT, "client", "src-tauri", "resources", "mods");
const TAURI_SERVER_DIR = join(ROOT, "client", "src-tauri", "resources", "server");
const TAURI_RESOURCES_DIR = join(ROOT, "client", "src-tauri", "resources");

// Reads the Frosty .fbmod header (title, category, version) from filePath.
function readFbmodIdentity(filePath) {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    const view = new DataView(buf.buffer, buf.byteOffset, bytesRead);
    let pos = 0;
    const u32 = () => {
      if (pos + 4 > bytesRead) return null;
      const v = view.getUint32(pos, true);
      pos += 4;
      return v;
    };
    const u64 = () => {
      if (pos + 8 > bytesRead) return null;
      const v = view.getBigUint64(pos, true);
      pos += 8;
      return v;
    };
    const sized = () => {
      if (pos + 1 > bytesRead) return null;
      const len = buf[pos++];
      if (pos + len > bytesRead) return null;
      const out = buf.subarray(pos, pos + len).toString("latin1");
      pos += len;
      return out;
    };
    const terminated = () => {
      const end = buf.indexOf(0, pos);
      if (end < 0 || end >= bytesRead) return null;
      const out = buf.subarray(pos, end).toString("latin1");
      pos = end + 1;
      return out;
    };
    if (u64() !== FBMOD_MAGIC) return null;
    const fmt = u32();
    if (!fmt || fmt < 1) return null;
    if (u64() === null || u32() === null) return null;
    const profile = sized();
    if (!profile || profile.toLowerCase() !== FBMOD_PROFILE) return null;
    if (u32() === null) return null;
    const title = terminated();
    const author = terminated();
    const category = terminated();
    const version = terminated();
    if (title === null || author === null || category === null || version === null) return null;
    return { title, category, version };
  } finally {
    closeSync(fd);
  }
}

// Removes all entries inside dir except .gitkeep.
function cleanDirKeepingGitkeep(dir) {
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    rmSync(join(dir, entry.name), { recursive: true, force: true });
  }
}

// Recursively copies srcDir into destDir while preserving .gitkeep.
function copyTree(srcDir, destDir, preserveGitkeep = true) {
  cleanDirKeepingGitkeep(destDir);
  if (!existsSync(srcDir)) return 0;
  let copied = 0;
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied += copyTree(src, dest, preserveGitkeep);
    } else if (entry.isFile()) {
      copyFileSync(src, dest);
      copied++;
    }
  }
  return copied;
}

// Copies src to dest when dest is missing, differs in size, or is older than src.
function copyIfDifferent(src, dest) {
  if (existsSync(dest)) {
    const a = statSync(src);
    const b = statSync(dest);
    if (a.size === b.size && a.mtimeMs <= b.mtimeMs) return false;
  }
  copyFileSync(src, dest);
  return true;
}

// Validates and copies the shipped EraLock .fbmod files (rows marked `shipped`) into the Tauri resource folder; parked files are removed.
function stageBundledMods() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.mods)) {
    throw new Error(`Invalid EraLock manifest at ${MANIFEST_PATH}`);
  }
  const shipped = manifest.mods.filter((mod) => mod.shipped === true);
  const wantedFiles = new Set(["eralock-manifest.json", ".gitkeep"]);
  for (const mod of shipped) {
    const srcPath = join(SOURCE_MODS_DIR, mod.file);
    if (!existsSync(srcPath)) {
      throw new Error(`Bundled EraLock source file missing: ${srcPath}`);
    }
    const header = readFbmodIdentity(srcPath);
    if (!header) {
      throw new Error(`Invalid .fbmod header in ${srcPath}`);
    }
    if (header.title !== mod.name || header.version !== mod.version) {
      throw new Error(
        `Manifest mismatch for ${mod.file}: header=(${header.title}, ${header.version}), manifest=(${mod.name}, ${mod.version})`,
      );
    }
    wantedFiles.add(mod.file);
  }

  for (const targetDir of [TAURI_MODS_DIR]) {
    mkdirSync(targetDir, { recursive: true });
    for (const existing of readdirSync(targetDir)) {
      if (!wantedFiles.has(existing)) {
        rmSync(join(targetDir, existing), { recursive: true, force: true });
      }
    }
    copyFileSync(MANIFEST_PATH, join(targetDir, "eralock-manifest.json"));
    for (const mod of shipped) {
      copyIfDifferent(join(SOURCE_MODS_DIR, mod.file), join(targetDir, mod.file));
    }
  }
  console.log(`[prebuild] Staged ${shipped.length} shipped EraLock mod(s) -> tauri resources/mods`);
}

// Copies galaxy and faction JSON assets into Tauri's server resource folder.
function stageServerStaticAssets() {
  const galaxiesCount = copyTree(join(ROOT, "content", "galaxies"), join(TAURI_SERVER_DIR, "galaxies"));
  const factionsCount = copyTree(join(ROOT, "content", "factions"), join(TAURI_SERVER_DIR, "factions"));
  console.log(`[prebuild] Synced ${galaxiesCount} galaxy file(s) and ${factionsCount} faction file(s) -> tauri resources/server`);
}

// Copies the release gc-master binary into Tauri's server resource folder.
function stageServerBinary() {
  const name = process.platform === "win32" ? "gc-master.exe" : "gc-master";
  const src = join(ROOT, "target", "release", name);
  if (!existsSync(src)) {
    throw new Error(`${src} missing; run \`cargo build --release -p gc-master\` first`);
  }
  const destDir = join(TAURI_SERVER_DIR, "bin");
  mkdirSync(destDir, { recursive: true });
  copyFileSync(src, join(destDir, name));
  console.log(`[prebuild] Copied ${name} -> tauri resources/server/bin`);
}

// Reads one KEY=value from the repo-root .env (gitignored), or null.
function dotenvValue(key) {
  const path = join(ROOT, ".env");
  if (!existsSync(path)) return null;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0 && line.slice(0, eq).trim() === key) {
      const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

// Copies the EOS SDK DLL into Tauri's eos resource folder (gitignored); without the SDK the app ships with EOS off.
function stageEosRuntime() {
  const destDir = join(ROOT, "client", "src-tauri", "resources", "eos");
  mkdirSync(destDir, { recursive: true });
  const sdk = process.env.EOS_SDK_DIR || dotenvValue("EOS_SDK_DIR");
  const src = sdk ? join(sdk, "Bin", "EOSSDK-Win64-Shipping.dll") : null;
  if (!src || !existsSync(src)) {
    console.warn("[prebuild] EOS SDK not found (set EOS_SDK_DIR in .env); the build will have EOS relay hosting off");
    return;
  }
  copyFileSync(src, join(destDir, "EOSSDK-Win64-Shipping.dll"));
  // Epic's agreement (6.5) expects the notices for software inside its SDK to travel with the DLL.
  const notice = join(sdk, "..", "ThirdPartyNotices", "ThirdPartySoftwareNotice.txt");
  if (!existsSync(notice)) throw new Error(`EOS third-party notice missing: ${notice}`);
  copyFileSync(notice, join(destDir, "ThirdPartySoftwareNotice.txt"));
  console.log("[prebuild] Copied EOSSDK-Win64-Shipping.dll -> tauri resources/eos");
}

// Files the Kyber CLI needs beside it; the leftover .old/.prev/.ours copies in third_party/kyber-cli are not shipped.
const KYBER_CLI_FILES = ["kyber_cli.exe", "rust_lib.dll", "maxima-service.exe", "maxima-bootstrap.exe"];
// Text only our Kyber build contains (its startup log line); the stock Kyber.dll lacks it and must not be shipped.
const KYBER_GC_MARKER = "[GC] Kyber.dll build";

// Stages the Kyber CLI and our Kyber.dll into Tauri's gitignored resource folders; the installer build requires them.
function stageKyber(required) {
  const cliSrc = join(ROOT, "third_party", "kyber-cli");
  const cliDest = join(ROOT, "client", "src-tauri", "resources", "kyber-cli");
  const dllDest = join(ROOT, "client", "src-tauri", "resources", "kyber-module");
  const dllSrc = process.env.KYBER_DLL || dotenvValue("KYBER_DLL") || KYBER_DLL;
  const problems = [];
  for (const name of KYBER_CLI_FILES) {
    if (!existsSync(join(cliSrc, name))) problems.push(`${join(cliSrc, name)} is missing (run scripts/build/build-kyber-cli.ps1)`);
  }
  if (!existsSync(dllSrc)) {
    problems.push(`${dllSrc} is missing (build Kyber.dll with bazel, or set KYBER_DLL in .env)`);
  } else if (!readFileSync(dllSrc).includes(Buffer.from(KYBER_GC_MARKER))) {
    problems.push(`${dllSrc} is not the Galactic Conquest build of Kyber.dll (no "${KYBER_GC_MARKER}" strings); set KYBER_DLL`);
  }
  if (problems.length > 0) {
    const message = `Kyber is not staged:\n- ${problems.join("\n- ")}`;
    if (required) throw new Error(message);
    console.warn(`[prebuild] ${message}\n[prebuild] This build will not include Kyber; fine for development.`);
    return;
  }
  cleanDirKeepingGitkeep(cliDest);
  cleanDirKeepingGitkeep(dllDest);
  for (const name of KYBER_CLI_FILES) copyFileSync(join(cliSrc, name), join(cliDest, name));
  copyFileSync(dllSrc, join(dllDest, "Kyber.dll"));
  // Data Kyber.dll reads from its own folder: kit ids for kits not loaded yet, unlock bits for the star card UI.
  copyFileSync(join(ROOT, "content", "factions", "gc-kit-ids.txt"), join(dllDest, "gc-kit-ids.txt"));
  copyFileSync(join(ROOT, "content", "factions", "gc-unlock-bits.txt"), join(dllDest, "gc-unlock-bits.txt"));
  // A Bazel-built DLL is read-only, and a read-only copy blocks Tauri's next copy of the resources.
  chmodSync(join(dllDest, "Kyber.dll"), 0o666);
  const sha = createHash("sha256").update(readFileSync(dllSrc)).digest("hex");
  console.log(`[prebuild] Staged Kyber CLI (${KYBER_CLI_FILES.length} files) and Kyber.dll (sha256 ${sha.slice(0, 16)}) -> tauri resources`);
}

// Files the stable plugin folder must not ship: gc-master writes them per match.
const PLUGIN_SKIP = new Set(["gc-config.lua", "gc-conquest.json"]);

// Copies the gc-conquest Lua plugin into Tauri's gitignored resource folder; every installed client needs it.
function stagePlugin() {
  const src = join(ROOT, "kyber-plugin", "gc-conquest");
  const dest = join(ROOT, "client", "src-tauri", "resources", "kyber-plugin");
  if (!existsSync(join(src, "plugin.json"))) {
    throw new Error(`${join(src, "plugin.json")} is missing`);
  }
  cleanDirKeepingGitkeep(dest);
  const copy = (from, to) => {
    mkdirSync(to, { recursive: true });
    let count = 0;
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (PLUGIN_SKIP.has(entry.name)) continue;
      if (entry.isDirectory()) count += copy(join(from, entry.name), join(to, entry.name));
      else if (entry.isFile()) {
        copyFileSync(join(from, entry.name), join(to, entry.name));
        count++;
      }
    }
    return count;
  };
  console.log(`[prebuild] Staged gc-conquest plugin (${copy(src, dest)} files) -> tauri resources/kyber-plugin`);
}

// Counts the .ogg tracks under a folder, including subfolders.
function countOggFiles(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) count += countOggFiles(path);
    else if (entry.name.endsWith(".ogg")) count++;
  }
  return count;
}

// Checks the gitignored music folder; the installer ships it, so an empty folder fails that build.
function checkMusic(required) {
  const dir = join(ROOT, "client", "src", "assets", "music");
  const count = existsSync(dir) ? countOggFiles(dir) : 0;
  if (count > 0) {
    console.log(`[prebuild] Music: ${count} track(s) in client/src/assets/music (gitignored, shipped with the installer)`);
    return;
  }
  const message = "No music in client/src/assets/music. Copy the .ogg tracks there; the folder is gitignored.";
  if (required) throw new Error(message);
  console.warn(`[prebuild] ${message}\n[prebuild] This build will have no music; fine for development.`);
}

const args = new Set(process.argv.slice(2));
if (args.has("--post-server")) {
  stageServerBinary();
} else {
  checkMusic(args.has("--require-music"));
  stageBundledMods();
  stageServerStaticAssets();
  stageEosRuntime();
  stagePlugin();
  stageKyber(args.has("--require-kyber"));
}
// Copies keep the source's time; a future one (seen on gc-master.exe) makes cargo rebuild the client on every build.
for (const path of clampFutureMtimes(TAURI_RESOURCES_DIR)) console.log(`[prebuild] Reset future file time: ${path}`);
