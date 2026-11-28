// Browser dev stub: no spawn; join/resume use an external master origin.
import { Result } from "true-myth/result";
import {
  MasterServerPort,
  type BuildFreshness,
  type MasterServerInfo,
  type MasterServerStatus,
} from "./MasterServerPort.js";

/** Resolves the dev master HTTP origin from ?server= or loopback default. */
export class BrowserDevMasterServerPort extends MasterServerPort {
  private static _instance: BrowserDevMasterServerPort | undefined;

  private constructor() {
    super();
  }

  /** Shared browser-dev port (no local spawn). */
  static get instance(): BrowserDevMasterServerPort {
    BrowserDevMasterServerPort._instance ??= new BrowserDevMasterServerPort();
    return BrowserDevMasterServerPort._instance;
  }

  /** Default master origin for Vite dev without Tauri. */
  static devServerOrigin(): string {
    if (typeof window === "undefined") {
      return "http://127.0.0.1:8000";
    }
    const param = new URLSearchParams(window.location.search).get("server");
    if (param && param.trim().length > 0) {
      const trimmed = param.trim().replace(/\/+$/, "");
      if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        return trimmed;
      }
      return `http://${trimmed}`;
    }
    return "http://127.0.0.1:8000";
  }

  /** Host spawn is unavailable in plain browser dev. */
  async start(_configJson: string): Promise<Result<MasterServerInfo, string>> {
    return Result.err(
      "Hosting requires the desktop app. In browser dev, run a master separately and use Join or Resume.",
    );
  }

  /** No-op stop in browser dev. */
  async stop(): Promise<Result<void, string>> {
    return Result.ok(undefined);
  }

  /** Always reports not running locally. */
  async status(): Promise<MasterServerStatus> {
    return { running: false };
  }

  /** No local host process to compare in browser dev (its own Vite/tsx dev loop reloads live). */
  async buildFreshness(): Promise<BuildFreshness> {
    return { running: false, stale: false };
  }

  /** No exit events without a local child. */
  onExited(_listener: (code: number | null) => void): () => void {
    return () => {};
  }
}
