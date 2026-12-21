// Node-only driver for `battle_rig`: one headless PC whose desktop shell, game, and Kyber logs are its own.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Result } from "true-myth";
import { TlsProxyPort, type ProxyTarget } from "../CampaignTransport.js";
import type { ModIdentity } from "../../mods/types.js";

/** Repo root, from this file's folder. */
const ROOT = resolve(__dirname, "../../../..");
/** Where `cargo build --example battle_rig` puts the rig; `GC_BATTLE_RIG_BIN` points at another build. */
export const BATTLE_RIG_BIN =
  process.env.GC_BATTLE_RIG_BIN ?? join(ROOT, "client", "src-tauri", "target", "debug", "examples", "battle_rig.exe");
/** This PC's Kyber mods folder (or `GC_MODS_DIR`): both rigs load the campaign's mods from it, as two PCs with them installed would. */
const SHARED_MODS_DIR =
  process.env.GC_MODS_DIR ?? join(process.env.APPDATA ?? "", "ArmchairDevelopers", "Kyber", "Mods");
/** Longest wait for the rig's ready line. */
const READY_TIMEOUT_MS = 30_000;
/** Lines in a Kyber module log that mean the game crashed. */
const CRASH_MARKERS = ["Crash detected", "----- CRASH DISASM -----", "minidump wrote", "Redirecting crash to Sentry"];

/**
 * How a rig starts: `eosSlot` gives it its own EOS player and `eosFault: "udp-dropped"` makes its network drop EOS UDP
 * or `"udp-over-<bytes>"` drop large datagrams, and `"clock-ahead-<n>[m|h]"` / `"clock-behind-<n>[m|h]"` sets its clock off
 * (all debug builds); `kyber: false` skips Kyber for EOS-only rigs; `bin` runs another rig build (a release one);
 * `env` adds variables the rig and the games it starts inherit (plugin test switches such as `GC_BLAST_SCORE_LIMIT`).
 */
export type RigOptions = { eosSlot?: string; eosFault?: string; kyber?: boolean; bin?: string; env?: Record<string, string> };

/** The battle shell gc-master calls on the host PC. */
export type RigShell = { url: string; token: string; pluginDir: string };

/** A reply waiting for its line. */
type Pending = { done: (value: unknown) => void; fail: (error: Error) => void };

/** Where the foreground settled after one after-battle hand-off, as the rig reads it. */
export type HandOffOutcome = { gameWasInFront: boolean; gameMinimized: boolean; foreground: "map" | "other" | "game" | "elsewhere" };
/** The hand-off from a game in front, and from a game behind another app. */
export type HandOffReport = { fromFront: HandOffOutcome; fromBehind: HandOffOutcome };

/** One running rig process: a PC with its own APPDATA, so its kyber_cli and game logs stay apart. */
export class BattleRig {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Every game pid this rig started or was told about. */
  readonly games = new Set<number>();

  private constructor(
    readonly name: string,
    private readonly child: ChildProcess,
    /** The APPDATA this rig and its games run with. */
    readonly appData: string,
  ) {
    createInterface({ input: child.stdout! }).on("line", (line) => this.onLine(line));
    child.once("exit", (code) => {
      for (const waiting of this.pending.values()) waiting.fail(new Error(`${name}: battle_rig exited with ${code}`));
      this.pending.clear();
    });
  }

  /** True when the rig binary is built. */
  static available(): boolean {
    return existsSync(BATTLE_RIG_BIN);
  }

  /** Starts a rig named `name` with APPDATA and logs under `dir` (mods from this PC's Kyber mods folder), and waits until it is set up. */
  static async start(name: string, dir: string, options: RigOptions = {}): Promise<BattleRig> {
    const appData = join(dir, "roaming");
    const temp = join(dir, "tmp");
    for (const folder of [appData, temp]) mkdirSync(folder, { recursive: true });
    const args = ["--log-dir", join(dir, "logs")];
    if (options.eosSlot) args.push("--eos-slot", options.eosSlot);
    if (options.eosFault) args.push("--eos-fault", options.eosFault);
    if (options.kyber === false) args.push("--no-kyber");
    const child = spawn(options.bin ?? BATTLE_RIG_BIN, args, {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, ...options.env, GC_MODS_DIR: SHARED_MODS_DIR, APPDATA: appData, TEMP: temp, TMP: temp },
    });
    await BattleRig.readyLine(name, child);
    return new BattleRig(name, child, appData);
  }

  /** Sends one command and resolves with its value; rejects with the rig's error or after `timeoutMs`. */
  call<T>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 120_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`${this.name}: ${cmd} took longer than ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, {
        done: (value) => {
          clearTimeout(timer);
          done(value as T);
        },
        fail: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      this.child.stdin!.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
    });
  }

  /** Starts a parked Battlefront with `mods`, as the map does on entry. */
  async park(mods: ModIdentity[]): Promise<number> {
    const pid = await this.call<number>("park", { mods }, 600_000);
    this.games.clear();
    this.games.add(pid);
    return pid;
  }

  /** Joins Kyber server `serverId` the way the map's battle join does; returns true when Battlefront launched. */
  async join(serverId: string, password: string, mods: ModIdentity[]): Promise<boolean> {
    const pid = await this.call<number | null>("join", { serverId, password, mods }, 600_000);
    if (pid !== null) {
      this.games.clear();
      this.games.add(pid);
    }
    return pid !== null;
  }

  /** Runs the app's after-battle hand-off on game `pid` against stand-in map and other-app windows (takes the desktop's foreground). */
  handOff(pid: number): Promise<HandOffReport> {
    return this.call<HandOffReport>("handOff", { pid }, 120_000);
  }

  /** Games of this rig that are no longer running. */
  deadGames(): number[] {
    return [...this.games].filter((pid) => !BattleRig.alive(pid));
  }

  /** Games of this rig that are still running. */
  liveGames(): number[] {
    return [...this.games].filter((pid) => BattleRig.alive(pid));
  }

  /** Suspends every thread of game `pid` (NtSuspendProcess): it stops sending while its sockets stay open, like a PC whose network died. */
  freezeGame(pid: number): void {
    const script = [
      `Add-Type -Namespace GcRig -Name Nt -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid); [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);'`,
      `$process = [GcRig.Nt]::OpenProcess(0x0800, $false, ${pid})`,
      `if ($process -eq [IntPtr]::Zero) { exit 2 }`,
      `exit ([GcRig.Nt]::NtSuspendProcess($process))`,
    ].join("; ");
    const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`${this.name}: could not suspend game ${pid} (status ${result.status}): ${result.stderr}`);
  }

  /** Kills game `pid` and stops watching it, as when a frozen PC is switched off. */
  endGame(pid: number): void {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)]);
    this.games.delete(pid);
  }

  /** Crash lines in this rig's Kyber module logs. */
  crashLines(): string[] {
    return this.logText()
      .split(/\r?\n/)
      .filter((line) => CRASH_MARKERS.some((marker) => line.includes(marker)));
  }

  /** This rig's Kyber module logs, oldest file first; its length marks a point to search from. */
  logText(): string {
    const logs = join(this.appData, "ArmchairDevelopers", "Kyber", "Logs");
    if (!existsSync(logs)) return "";
    return readdirSync(logs)
      .filter((file) => file.startsWith("kyber_") && file.endsWith(".log"))
      .sort()
      .map((file) => readFileSync(join(logs, file), "utf8"))
      .join("\n");
  }

  /** Whether the Kyber module logs contain `first` after position `since` of `logText()`, and `then` after that. */
  logHasSince(since: number, first: string, then?: string): boolean {
    const text = this.logText();
    const at = text.indexOf(first, since);
    return at >= 0 && (then === undefined || text.indexOf(then, at) >= 0);
  }

  /** Closes stdin (the rig stops its kyber_cli) and kills any game it left running. */
  async stop(): Promise<void> {
    const exited = this.child.exitCode !== null ? Promise.resolve() : new Promise((done) => this.child.once("exit", done));
    this.child.stdin?.end();
    await Promise.race([exited, new Promise((done) => setTimeout(done, 15_000))]);
    if (this.child.exitCode === null) this.child.kill();
    for (const pid of this.games) {
      if (BattleRig.alive(pid)) spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)]);
    }
  }

  /** Routes a reply to its caller and records games the battle shell launched. */
  private onLine(line: string): void {
    let message: { id?: number; ok?: boolean; value?: unknown; error?: string; event?: string; pid?: number };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.event === "game" && typeof message.pid === "number") this.games.add(message.pid);
    if (typeof message.id !== "number") return;
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id);
    if (message.ok) waiting.done(message.value);
    else waiting.fail(new Error(`${this.name}: ${message.error ?? "failed"}`));
  }

  /** True while process `pid` exists. */
  private static alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }

  /** Resolves once the rig prints its ready line; rejects on a fatal line, an exit, or a stall. */
  private static readyLine(name: string, child: ChildProcess): Promise<void> {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`${name}: battle_rig printed no ready line`)), READY_TIMEOUT_MS);
      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (line) => {
        if (line.includes('"event":"fatal"')) fail(new Error(`${name}: ${line}`));
        if (!line.includes('"event":"ready"')) return;
        clearTimeout(timer);
        lines.close();
        done();
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`${name}: battle_rig exited with ${code} before it was ready`));
      });
    });
  }
}

/** The pin proxy of a rig, as the desktop app's `open_pinned_proxy` command. */
export class RigTlsProxyPort extends TlsProxyPort {
  constructor(private readonly rig: BattleRig) {
    super();
  }

  /** Opens the rig's real pinned proxy to the first answering target and returns its loopback origin. */
  async open(target: { targets: readonly ProxyTarget[]; fingerprint: string }): Promise<Result<string, string>> {
    try {
      return Result.ok(await this.rig.call<string>("proxy", { targets: target.targets, fingerprint: target.fingerprint }));
    } catch (error) {
      return Result.err(error instanceof Error ? error.message : String(error));
    }
  }

  /** Opens the rig's real pinned proxy over EOS to host `peer` and returns its loopback origin. */
  async openEos(target: { peer: string; fingerprint: string }): Promise<Result<string, string>> {
    try {
      return Result.ok(await this.rig.call<string>("eosProxy", { peer: target.peer, fingerprint: target.fingerprint }));
    } catch (error) {
      return Result.err(error instanceof Error ? error.message : String(error));
    }
  }
}
