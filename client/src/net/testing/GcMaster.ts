// Node-only e2e helper: spawns the built `gc-master` binary with a JSON config and waits for its ready line.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

/** The ready line gc-master prints on stdout. */
export type GcMasterReady = {
  event: "ready";
  port: number;
  publicAddress: string;
  joinCode: string;
  matchID: string;
  bindHost: string;
  hostRegistered: boolean;
  certFingerprint?: string;
};

/** Repo root, from this file's folder. */
const ROOT = resolve(__dirname, "../../../..");
/** Test-only galaxy fixtures (classic, duel); never the shipped list. */
export const TEST_GALAXIES_DIR = join(ROOT, "content", "test", "galaxies");

/** Where `cargo build -p gc-master` puts the binary. */
/** The gc-master binary the e2e suites run; `GC_MASTER_BIN` points them at another build (one the dev app does not lock). */
export const GC_MASTER_BIN = process.env.GC_MASTER_BIN ?? join(ROOT, "target", "debug", process.platform === "win32" ? "gc-master.exe" : "gc-master");

/** Longest wait for the ready line. */
const READY_TIMEOUT_MS = 20_000;
/** How long a server whose stdin closed may take to exit before it is killed (the desktop shell's grace). */
const STOP_GRACE_MS = 5_000;

/** One running gc-master process with its own data dir. */
export class GcMaster {
  private constructor(
    private child: ChildProcess,
    private readonly dataDir: string,
    readonly ready: GcMasterReady,
    private config: Record<string, unknown>,
    private env: Record<string, string>,
  ) {}

  /** True when the binary is built; e2e suites skip otherwise. */
  static available(): boolean {
    return existsSync(GC_MASTER_BIN);
  }

  /** Spawns gc-master with `config` (its dataDir is replaced by a fresh temp dir) piped on stdin and `env` added to its environment. */
  static async start(config: Record<string, unknown>, env: Record<string, string> = {}): Promise<GcMaster> {
    const dataDir = mkdtempSync(join(tmpdir(), "gc-master-e2e-"));
    const withDir = { ...config, dataDir };
    const { child, ready } = await GcMaster.spawnWith(withDir, env);
    return new GcMaster(child, dataDir, ready, withDir, env);
  }

  /** Kills the process without a graceful close and starts it again on the same port and data dir. */
  async restart(): Promise<void> {
    await this.kill();
    const server = { ...(this.config.server as Record<string, unknown>), port: this.ready.port };
    const { child } = await GcMaster.spawnWith({ ...this.config, server }, this.env);
    this.child = child;
  }

  /**
   * Stops the process gracefully (so its last save is written) and starts it again on the same port and data dir with
   * `config` and `env` (by default the current ones): the saved campaign is loaded and a new config only changes how it
   * is hosted.
   */
  async restartWith(config: Record<string, unknown> = this.config, env: Record<string, string> = this.env): Promise<void> {
    await this.close();
    const server = { ...(config.server as Record<string, unknown>), port: this.ready.port };
    const withDir = { ...config, server, dataDir: this.dataDir };
    const { child } = await GcMaster.spawnWith(withDir, env);
    this.child = child;
    this.config = withDir;
    this.env = env;
  }

  /** Spawns the binary with `config` on stdin, which stays open as the desktop shell keeps it, and waits for its ready line. */
  private static async spawnWith(
    config: Record<string, unknown>,
    env: Record<string, string>,
  ): Promise<{ child: ChildProcess; ready: GcMasterReady }> {
    const child = spawn(GC_MASTER_BIN, ["--config", "-"], { cwd: ROOT, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
    child.stdin!.write(JSON.stringify(config));
    return { child, ready: await GcMaster.readyLine(child) };
  }

  /** A loopback local-hosting config with Kyber off and the given campaign settings. */
  static config(bootstrapToken: string, campaign: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      server: { host: "127.0.0.1", port: 0, publicAddress: "127.0.0.1:0" },
      auth: { bootstrapToken },
      campaign: { name: "E2E campaign", galaxyId: "classic", expandedMaps: false, ...campaign },
      galaxies: { userDir: TEST_GALAXIES_DIR },
      hosting: { mode: "local" },
      kyber: { enabled: false },
    };
  }

  /** `http://127.0.0.1:<port>`. */
  get origin(): string {
    return `http://127.0.0.1:${this.ready.port}`;
  }

  /** Stops the process as the desktop shell does (closes stdin, kills after a grace) and deletes its data dir. */
  async stop(): Promise<void> {
    await this.close();
    rmSync(this.dataDir, { recursive: true, force: true });
  }

  /** Resolves true once the process has exited after closing its stdin, false when it is still running after the grace. */
  async closeStdin(): Promise<boolean> {
    if (this.child.exitCode !== null) return true;
    const exited = new Promise<boolean>((done) => this.child.once("exit", () => done(true)));
    this.child.stdin?.end();
    const late = new Promise<boolean>((done) => setTimeout(() => done(false), STOP_GRACE_MS));
    return Promise.race([exited, late]);
  }

  /** Closes stdin so the server shuts down gracefully, and kills it when the grace runs out. */
  private async close(): Promise<void> {
    if (!(await this.closeStdin())) await this.kill();
  }

  /** Kills the process and waits for it to exit. */
  private async kill(): Promise<void> {
    if (this.child.exitCode !== null) return;
    const exited = new Promise((done) => this.child.once("exit", done));
    this.child.kill();
    await exited;
  }

  /** Resolves with the parsed ready line, or rejects when the process exits or stalls first. */
  private static readyLine(child: ChildProcess): Promise<GcMasterReady> {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error("gc-master printed no ready line")), READY_TIMEOUT_MS);
      createInterface({ input: child.stdout! }).on("line", (line) => {
        if (!line.includes('"event":"ready"')) return;
        clearTimeout(timer);
        done(JSON.parse(line) as GcMasterReady);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`gc-master exited with ${code} before it was ready`));
      });
    });
  }
}
