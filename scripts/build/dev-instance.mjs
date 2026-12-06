// Starts an extra dev client that acts like a separate PC: its own data folder, webview storage, and mods folder.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { clampFutureMtimes } from "./mtime.mjs";

const root = resolve(import.meta.dirname, "..", "..");
const clientDir = join(root, "client");
const tauriDir = join(clientDir, "src-tauri");
// Own target folder so this build never fights `tauri dev` over a running client.exe.
const targetDir = join(tauriDir, "target", "instance");
const devUrl = "http://localhost:1420";
const baseIdentifier = "com.battlefront.conquest";
// Set on the copy of this script that runs as the other Windows user; it skips the build and the Vite start.
const innerFlag = "--inner";
const usage = `Usage: npm run dev:instance -- [name] [--no-mods] [--no-game] [--fresh] [--display-name <name>] [--as <windows user>]

  name        Instance name (a-z, 0-9, -). Default "b". Each name keeps its own profile.
  --no-mods   Start with an empty mods folder and no collections (default: copy Kyber's mods and the main
              dev profile's collections).
  --no-game   Never start Battlefront from this instance. Without it the instance runs its own game next to
              the main app's: its Kyber logs and settings go to its own APPDATA (<profile>/roaming).
  --fresh     Wipe this instance's profile first (localStorage, saved sessions, logs, everything) and its EOS
              Device ID, so it signs in as a new EOS player.
  --display-name NAME
              Show exactly NAME instead of the EA persona as your name (A-Z, a-z, 0-9, _ . -, at most 24).
              Use it to stay anonymous in recordings.
  --as USER   Run the instance as another local Windows user, for its own EA sign-in. EOS needs no second
              user: every instance already signs in as its own EOS player (the Device ID slot named after it).
              Windows asks for that user's password. The user needs read access to this repo, and
              "main dev profile" above means that user's own normal profile.`;

// Reads the command line into options; exits with the usage text on a bad argument.
function parseArgs(argv) {
  const options = {
    name: "b", mods: true, game: true, fresh: false, displayName: null, asUser: null, inner: false, passthrough: [],
  };
  const flags = { "--no-mods": () => (options.mods = false), "--no-game": () => (options.game = false),
    "--fresh": () => (options.fresh = true) };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") exitWithUsage(null);
    else if (arg === "--as") options.asUser = windowsUser(argv[++i]);
    else if (arg === "--display-name") {
      options.displayName = displayName(argv[++i]);
      options.passthrough.push(arg, options.displayName);
      continue;
    } else if (arg === innerFlag) options.inner = true;
    else if (flags[arg]) flags[arg]();
    else if (/^[a-z0-9][a-z0-9-]{0,23}$/.test(arg)) options.name = arg;
    else exitWithUsage(`Unknown argument: ${arg}`);
    if (arg !== "--as" && arg !== innerFlag) options.passthrough.push(arg);
  }
  return options;
}

// Checks a Windows account name (`user` or `MACHINE\user`); exits with the usage text when it is missing or odd.
function windowsUser(value) {
  if (value && /^[\w.-]+(\\[\w.-]+)?$/.test(value)) return value;
  return exitWithUsage(`--as needs a Windows user name, got: ${value ?? "nothing"}`);
}

// Checks a display name override (same rule as the shell's); exits with the usage text when it is missing or odd.
function displayName(value) {
  if (value && /^[A-Za-z0-9_.-]{1,24}$/.test(value)) return value;
  return exitWithUsage(`--display-name needs A-Z, a-z, 0-9, _ . - (at most 24), got: ${value ?? "nothing"}`);
}

// Prints the usage (and an error, if any) and exits.
function exitWithUsage(error) {
  if (error) console.error(error);
  console.log(usage);
  process.exit(error ? 1 : 0);
}

// %LOCALAPPDATA%\<identifier>: the folder Tauri uses for app-local data, webview storage included.
function profileDir(identifier) {
  const base = process.env.LOCALAPPDATA;
  if (!base) throw new Error("LOCALAPPDATA is not set.");
  return join(base, identifier);
}

// Mirrors a folder: big files are hard-linked (no copy cost), JSON is copied because the app rewrites it in place.
function mirrorFolder(from, to) {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  if (!existsSync(from)) return;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) mirrorFolder(source, target);
    else if (entry.name.endsWith(".json")) copyFileSync(source, target);
    else linkOrCopy(source, target);
  }
}

// Hard-links a file, falling back to a copy (other drive, or a file system without links).
function linkOrCopy(source, target) {
  try {
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

// Copies one file or folder when it exists; files the main app holds open are skipped with a warning.
function copyIfPresent(from, to) {
  if (!existsSync(from)) return;
  try {
    cpSync(from, to, { recursive: true, force: true, errorOnExist: false });
  } catch (error) {
    console.warn(`[dev-instance] could not copy all of ${from}: ${error.message}`);
  }
}

// Kyber's shared mods folder, which the normal app uses (`%APPDATA%\ArmchairDevelopers\Kyber\Mods`).
function kyberModsDir() {
  const base = process.env.APPDATA;
  if (!base) throw new Error("APPDATA is not set.");
  return join(base, "ArmchairDevelopers", "Kyber", "Mods");
}

// Sets the instance's own mods folder (a mirror of Kyber's) and collections from the flags.
function prepareMods(main, instance, keep) {
  rmSync(join(instance, "mod-catalogs.json"), { force: true });
  if (!keep) {
    rmSync(join(instance, "mods"), { recursive: true, force: true });
    mkdirSync(join(instance, "mods"), { recursive: true });
    return;
  }
  mirrorFolder(kyberModsDir(), join(instance, "mods"));
  copyIfPresent(join(main, "mod-catalogs.json"), join(instance, "mod-catalogs.json"));
}

// True when the Vite dev server answers.
async function viteIsUp() {
  try {
    await fetch(devUrl);
    return true;
  } catch {
    return false;
  }
}

// Reuses the running Vite server (from `tauri dev`), or starts one and waits for it.
async function ensureVite() {
  if (await viteIsUp()) return null;
  console.log("[dev-instance] starting Vite on port 1420");
  const vite = spawn("npm run dev", { cwd: clientDir, stdio: "ignore", shell: true });
  for (let tries = 0; tries < 120; tries++) {
    await new Promise((done) => setTimeout(done, 500));
    if (await viteIsUp()) return vite;
  }
  throw new Error("Vite did not start on port 1420.");
}

// Builds the debug client into the instance target folder.
function buildClient() {
  // A resource file dated in the future makes cargo rebuild (and relink, which fails while an instance runs) every time.
  for (const dir of [join(tauriDir, "resources"), join(clientDir, "game-assets")]) {
    for (const path of clampFutureMtimes(dir)) console.log(`[dev-instance] reset future file time: ${path}`);
  }
  console.log("[dev-instance] building the client (the first build takes a few minutes)");
  const result = spawnSync("cargo build", {
    cwd: tauriDir, stdio: "inherit", shell: true, env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  });
  if (result.status !== 0) throw new Error("cargo build failed. If another instance is running, close it and retry.");
  return join(targetDir, "debug", "client.exe");
}

// Environment for the instance: its name, game switch, own temp folder, own mods folder, and (game on) own APPDATA.
function instanceEnv(options, instance) {
  const temp = join(instance, "tmp");
  mkdirSync(temp, { recursive: true });
  const env = { ...process.env, GC_INSTANCE: options.name, TEMP: temp, TMP: temp };
  // Kyber's module log (which the shell watches for Ingame and crashes) and kyber_cli's files follow %APPDATA%;
  // the EA sign-in, WebView2 and Tauri's folders use known-folder paths and stay put.
  if (options.game) {
    env.APPDATA = join(instance, "roaming");
    mkdirSync(env.APPDATA, { recursive: true });
  }
  delete env.GC_DATA_DIR;
  env.GC_MODS_DIR = join(instance, "mods");
  if (!options.game) env.GC_INSTANCE_NO_GAME = "1";
  if (options.displayName) env.GC_INSTANCE_DISPLAY_NAME = options.displayName;
  else delete env.GC_INSTANCE_DISPLAY_NAME;
  return env;
}

// Pid of the client whose WebView2 uses this profile (its browser process names the folder), or null.
function runningClientPid(instance) {
  const folder = join(instance, "EBWebView").replaceAll("'", "''");
  const query = `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | `
    + `Where-Object { $_.CommandLine -like '*${folder}*' } | Select-Object -First 1 -ExpandProperty ParentProcessId`;
  const result = spawnSync("powershell", ["-NoProfile", "-Command", query], { encoding: "utf8" });
  const pid = Number.parseInt(result.stdout?.trim() ?? "", 10);
  return Number.isNaN(pid) ? null : pid;
}

// Stops when this instance is already open: its files are in use and a second copy would share them.
function ensureNotRunning(name, instance) {
  const pid = runningClientPid(instance);
  if (pid !== null) throw new Error(`Instance "${name}" is already running (pid ${pid}). Close its window first.`);
}

// The runas program argument: the whole inner command line in quotes, with its own quotes escaped.
// `cmd /S /K` keeps the window open even when node fails before its own log starts.
// `--preserve-symlinks-main`: node would otherwise lstat every parent of the script, and the other user may not
// read `C:\Users\<you>` or OneDrive (it only has access inside the repo).
function runasProgram(options) {
  const script = [`"${process.execPath}"`, "--preserve-symlinks-main", `"${import.meta.filename}"`];
  const node = [...script, ...options.passthrough, innerFlag].join(" ");
  const line = `cmd /S /K "${node}"`;
  return `"${line.replaceAll('"', '\\"')}"`;
}

// Starts this script again as another Windows user (Windows asks for the password here); true when it started.
function startAsUser(options) {
  console.log(`[dev-instance] starting "${options.name}" as Windows user ${options.asUser}`);
  const result = spawnSync("runas", [`/user:${options.asUser}`, runasProgram(options)], {
    stdio: "inherit", windowsVerbatimArguments: true,
  });
  return result.status === 0;
}

// Builds and serves the client, then hands the instance to the other Windows user; keeps Vite up if it started it.
async function launchAsUser(options) {
  const vite = await ensureVite();
  buildClient();
  if (!startAsUser(options)) {
    if (vite?.pid) spawnSync("taskkill", ["/T", "/F", "/PID", String(vite.pid)]);
    throw new Error(`runas did not start the instance (wrong password, or no Windows user "${options.asUser}").`);
  }
  await reportInnerStart(options.name);
  if (!vite) return;
  console.log("[dev-instance] keep this open: it serves Vite for the instance. Ctrl+C stops Vite.");
  process.on("SIGINT", () => {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(vite.pid)]);
    process.exit(0);
  });
  setInterval(() => {}, 1 << 30);
}

// Vite and the built client; the copy running as another user cannot build, so it only checks they are there.
async function clientReadyHere(options) {
  if (!options.inner) return { vite: await ensureVite(), exe: buildClient() };
  if (!(await viteIsUp())) throw new Error("Vite is not running on port 1420.");
  const exe = join(targetDir, "debug", "client.exe");
  if (!existsSync(exe)) throw new Error(`Cannot read ${exe}. Give this Windows user read access to the repo.`);
  return { vite: null, exe };
}

// Prepares the profile, then runs the instance until its window closes.
// Deletes the instance's EOS Device ID entries (`eos-sdk:<product>:<n>:slot-<name>`) from Credential Manager.
function forgetEosSlot(name) {
  const listed = spawnSync("cmdkey", ["/list"], { encoding: "utf8" }).stdout ?? "";
  const suffix = `:slot-${name}`;
  for (const match of listed.matchAll(/Target:\s*(\S*target=eos-sdk:\S+)/g)) {
    if (!match[1].endsWith(suffix)) continue;
    const deleted = spawnSync("cmdkey", [`/delete:${match[1]}`], { encoding: "utf8" });
    console.log(`[dev-instance] ${deleted.status === 0 ? "removed" : "could not remove"} EOS Device ID ${match[1]}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.asUser && !options.inner) return launchAsUser(options);
  const mainProfile = profileDir(baseIdentifier);
  const instance = profileDir(`${baseIdentifier}.dev-${options.name}`);
  ensureNotRunning(options.name, instance);
  if (options.fresh) {
    rmSync(instance, { recursive: true, force: true });
    forgetEosSlot(options.name);
  }
  mkdirSync(instance, { recursive: true });
  prepareMods(mainProfile, instance, options.mods);
  const { vite, exe } = await clientReadyHere(options);
  console.log(`[dev-instance] "${options.name}": profile ${instance}`);
  console.log(`[dev-instance] mods ${options.mods ? "copied from Kyber's folder" : "none"}, game ${options.game ? "on" : "off"}`);
  const stdio = options.inner ? ["ignore", "pipe", "pipe"] : "inherit";
  const child = spawn(exe, [], { cwd: tauriDir, stdio, env: instanceEnv(options, instance) });
  if (options.inner) forwardOutput(child);
  const stop = () => {
    child.kill();
    if (vite?.pid) spawnSync("taskkill", ["/T", "/F", "/PID", String(vite.pid)]);
  };
  process.on("SIGINT", () => {
    stop();
    process.exit(0);
  });
  child.on("exit", (code) => {
    stop();
    if (options.inner) finishInner(`client exited with code ${code}`, instance);
    process.exit(code ?? 0);
  });
}

// Shared log of the copy running as another user: under %PUBLIC%, so the main user can read it.
function innerLogPath(name) {
  return join(process.env.PUBLIC ?? "C:\\Users\\Public", "gc-dev-instance", `${name}.log`);
}

// Copies everything this process prints into the shared log, starting it fresh.
function mirrorConsoleToFile(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${new Date().toISOString()} ${process.env.USERNAME ?? "?"} ${process.argv.slice(2).join(" ")}\n`);
  for (const level of ["log", "warn", "error"]) {
    const print = console[level].bind(console);
    console[level] = (...parts) => {
      print(...parts);
      appendFileSync(path, `${parts.join(" ")}\n`);
    };
  }
}

// Shows the client's stdout and stderr (a Rust panic lands there) and keeps them in the shared log.
function forwardOutput(child) {
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (text) => console.log(text.trimEnd()));
  }
}

// Ends the other user's copy: notes why and adds the app log's tail (its `cmd /K` window stays open).
function finishInner(reason, instance) {
  console.log(`[dev-instance] ${reason}`);
  const appLog = instance ? join(instance, "logs", "app.log") : null;
  if (appLog && existsSync(appLog)) {
    console.log("[dev-instance] last lines of the app log:");
    console.log(readFileSync(appLog, "utf8").trimEnd().split("\n").slice(-25).join("\n"));
  }
  console.log(`[dev-instance] this output is saved in ${innerLog}`);
}

// Waits briefly for the other user's copy to start its shared log, and says where to look either way.
async function reportInnerStart(name) {
  const path = innerLogPath(name);
  const since = Date.now() - 2000;
  for (let tries = 0; tries < 30; tries++) {
    if (existsSync(path) && statSync(path).mtimeMs >= since) {
      console.log(`[dev-instance] the instance started; its output is in its own window and in ${path}`);
      return;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  console.log(`[dev-instance] no log at ${path} after 15 s: node did not get far as that user. Its window stays open with the error.`);
}

// Path of the shared log while this copy runs as another user; null otherwise.
let innerLog = null;
if (process.argv.includes(innerFlag)) {
  innerLog = innerLogPath(process.argv.slice(2).find((arg) => /^[a-z0-9][a-z0-9-]{0,23}$/.test(arg)) ?? "b");
  mirrorConsoleToFile(innerLog);
  process.on("uncaughtException", (error) => {
    finishInner(`crashed: ${error.stack ?? error}`, null);
    process.exit(1);
  });
}

main().catch((error) => {
  console.error(`[dev-instance] ${error.message}`);
  if (process.argv.includes(innerFlag)) finishInner("stopped on the error above", null);
  process.exit(1);
});
