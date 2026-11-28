// Picks how this runtime claims the host seat: the desktop shell, or nothing in browser dev.
import { isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth/result";
import { HostClaimPort, type HostSeat } from "./HostClaimPort.js";
import { TauriHostClaim } from "./TauriHostClaim.js";

/** Refuses host claims outside the desktop app. */
class UnavailableHostClaim extends HostClaimPort {
  /** Refuses: browser dev cannot host. */
  async claimLocal(): Promise<Result<void, string>> {
    return Result.err(UNAVAILABLE);
  }

  /** Refuses: host login runs in the desktop shell only. */
  async claimRemote(): Promise<Result<void, string>> {
    return Result.err(UNAVAILABLE);
  }
}

const UNAVAILABLE = "Host login requires the desktop app.";

/** The host claim port for this runtime. */
export class HostClaim {
  private static _port: HostClaimPort | undefined;

  /** Shared port: the shell in the desktop app, a refusal elsewhere. */
  static get instance(): HostClaimPort {
    HostClaim._port ??= isTauri() ? new TauriHostClaim() : new UnavailableHostClaim();
    return HostClaim._port;
  }

  /** Replaces the port (tests run the protocol in Node). */
  static overrideForTests(port: HostClaimPort): void {
    HostClaim._port = port;
  }

  /** Forgets the chosen port (tests). */
  static resetForTests(): void {
    HostClaim._port = undefined;
  }
}

export type { HostSeat };
