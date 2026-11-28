// Tauri invoke bridge for host_claim_local and host_claim_remote.
import { invoke } from "@tauri-apps/api/core";
import { Result } from "true-myth/result";
import { HostClaimPort, type HostSeat } from "./HostClaimPort.js";

/** Host claims run by the desktop shell. */
export class TauriHostClaim extends HostClaimPort {
  /** Hosting on this PC; the shell keeps the generated password. */
  async claimLocal(origin: string, bootstrapToken: string, seat: HostSeat): Promise<Result<void, string>> {
    return TauriHostClaim.call(invoke("host_claim_local", { origin, bootstrapToken, seat }));
  }

  /** A server someone runs, with the password the player typed. */
  async claimRemote(
    origin: string,
    password: string,
    bootstrapToken: string | undefined,
    seat: HostSeat,
  ): Promise<Result<void, string>> {
    return TauriHostClaim.call(invoke("host_claim_remote", { origin, password, bootstrapToken: bootstrapToken ?? null, seat }));
  }

  /** A command's rejection as an error result. */
  private static async call(pending: Promise<unknown>): Promise<Result<void, string>> {
    try {
      await pending;
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(typeof error === "string" ? error : error instanceof Error ? error.message : "Host login failed.");
    }
  }
}
