// Singleton facade selecting Tauri or browser-dev master server ports.
import { Result } from "true-myth/result";
import { BrowserDevMasterServerPort } from "./BrowserDevMasterServerPort.js";
import {
  MasterServerPort,
  type BuildFreshness,
  type MasterServerInfo,
  type MasterServerStatus,
} from "./MasterServerPort.js";
import { ListingPublisher } from "./ListingPublisher.js";
import { TauriMasterServerPort } from "./TauriMasterServerPort.js";

/** App-facing master server spawn/stop helper. */
export class MasterServerHost {
  private static _instance: MasterServerHost | undefined;
  private readonly port: MasterServerPort;

  private constructor(port: MasterServerPort) {
    this.port = port;
  }

  /** Shared host helper bound to the current runtime. */
  static get instance(): MasterServerHost {
    if (!MasterServerHost._instance) {
      const port = TauriMasterServerPort.available()
        ? TauriMasterServerPort.instance
        : BrowserDevMasterServerPort.instance;
      MasterServerHost._instance = new MasterServerHost(port);
    }
    return MasterServerHost._instance;
  }

  /** Overrides the port (tests and fakes). */
  static overrideForTests(port: MasterServerPort): MasterServerHost {
    MasterServerHost._instance = new MasterServerHost(port);
    return MasterServerHost._instance;
  }

  /** Loopback or ?server= origin for browser dev joins. */
  static devServerOrigin(): string {
    return BrowserDevMasterServerPort.devServerOrigin();
  }

  /** Starts the master with validated config JSON (never logged). */
  start(configJson: string): Promise<Result<MasterServerInfo, string>> {
    return this.port.start(configJson);
  }

  /** Stops the local master process if running, and its public listing with it. */
  stop(): Promise<Result<void, string>> {
    ListingPublisher.instance.stop();
    return this.port.stop();
  }

  /** Returns whether the child process is still alive. */
  status(): Promise<MasterServerStatus> {
    return this.port.status();
  }

  /** Subscribes to process exit; returns unsubscribe. */
  onExited(listener: (code: number | null) => void): () => void {
    return this.port.onExited(listener);
  }

  /** Compares the running host's build against what's on disk right now. */
  buildFreshness(): Promise<BuildFreshness> {
    return this.port.buildFreshness();
  }
}
