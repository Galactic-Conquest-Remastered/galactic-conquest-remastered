// Tauri invoke bridge for start_master_server and exit events.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Result } from "true-myth/result";
import {
  MasterServerPort,
  type BuildFreshness,
  type MasterServerInfo,
  type MasterServerStatus,
} from "./MasterServerPort.js";

/** Master server control via Tauri IPC. */
export class TauriMasterServerPort extends MasterServerPort {
  private static _instance: TauriMasterServerPort | undefined;

  private constructor() {
    super();
  }

  /** Shared Tauri-backed port. */
  static get instance(): TauriMasterServerPort {
    TauriMasterServerPort._instance ??= new TauriMasterServerPort();
    return TauriMasterServerPort._instance;
  }

  /** Returns true when the webview runs inside Tauri. */
  static available(): boolean {
    return isTauri();
  }

  /** Starts the master with validated config JSON (never logged). */
  async start(configJson: string): Promise<Result<MasterServerInfo, string>> {
    if (!isTauri()) {
      return Result.err("Master server spawn requires the desktop app.");
    }
    try {
      const info = await invoke<MasterServerInfo>("start_master_server", {
        configJson,
      });
      return Result.ok(info);
    } catch (error) {
      return Result.err(formatInvokeError(error));
    }
  }

  /** Stops the local master process if running. */
  async stop(): Promise<Result<void, string>> {
    if (!isTauri()) {
      return Result.ok(undefined);
    }
    try {
      await invoke("stop_master_server");
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(formatInvokeError(error));
    }
  }

  /** Returns whether the child process is still alive. */
  async status(): Promise<MasterServerStatus> {
    if (!isTauri()) {
      return { running: false };
    }
    try {
      return await invoke<MasterServerStatus>("master_server_status");
    } catch {
      return { running: false };
    }
  }

  /** Compares the running host's build against what's on disk right now. */
  async buildFreshness(): Promise<BuildFreshness> {
    if (!isTauri()) {
      return { running: false, stale: false };
    }
    try {
      return await invoke<BuildFreshness>("master_server_build_freshness");
    } catch (error) {
      // Swallowed into a harmless "not stale" result for the banner, but logged: an invoke failure
      // here otherwise looks identical to "correctly not stale" with no way to tell them apart.
      console.error("master_server_build_freshness failed:", error);
      return { running: false, stale: false };
    }
  }

  /** Subscribes to master-server-exited on the main window. */
  onExited(listener: (code: number | null) => void): () => void {
    if (!isTauri()) {
      return () => {};
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<number | null>("master-server-exited", (event) => {
      if (!disposed) {
        listener(event.payload);
      }
    }).then((fn) => {
      unlisten = fn;
      if (disposed) {
        fn();
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }
}

/** Turns Tauri invoke failures into user-facing strings. */
function formatInvokeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Master server command failed.";
}
