// Abstract port for spawning the self-hosted master (Tauri or browser dev).
import { Result } from "true-myth/result";

/** Payload returned when the master process is ready. */
export type MasterServerInfo = {
  port: number;
  publicAddress: string;
  joinCode: string;
  matchID: string;
  localOrigin?: string;
  certFingerprint?: string;
};

/** Running-state snapshot from the shell. */
export type MasterServerStatus = {
  running: boolean;
  pid?: number;
  info?: MasterServerInfo;
};

/**
 * Compares the already-running local host's reported build against what `npm run build` has since
 * put on disk. A long-lived host process keeps executing whatever it loaded at spawn time until
 * restarted, so a server-side fix landing on disk never reaches it without a restart.
 */
export type BuildFreshness = {
  running: boolean;
  runningBuiltAt?: number;
  diskBuiltAt?: number;
  stale: boolean;
};

/** Swappable backend for master-server start/stop/status. */
export abstract class MasterServerPort {
  /** Starts the master with validated config JSON (never logged). */
  abstract start(configJson: string): Promise<Result<MasterServerInfo, string>>;

  /** Stops the local master process if running. */
  abstract stop(): Promise<Result<void, string>>;

  /** Returns whether the child process is still alive. */
  abstract status(): Promise<MasterServerStatus>;

  /** Compares the running host's build against what's on disk; see `BuildFreshness`. */
  abstract buildFreshness(): Promise<BuildFreshness>;

  /** Subscribes to process exit; returns unsubscribe. */
  abstract onExited(listener: (code: number | null) => void): () => void;
}
