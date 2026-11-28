// Port for making a seat the campaign host over OPAQUE; the desktop shell runs the protocol, not the webview.
import type { Result } from "true-myth/result";

/** The seat that becomes the host. */
export type HostSeat = {
  matchID: string;
  playerID: string;
  credentials: string;
};

/** Registers and proves the host password against one campaign origin. */
export abstract class HostClaimPort {
  /** Hosting on this PC: the shell makes, registers and keeps the password, so the webview never sees it. */
  abstract claimLocal(origin: string, bootstrapToken: string, seat: HostSeat): Promise<Result<void, string>>;

  /** A server someone runs: registers `password` first when a bootstrap token is given, then logs `seat` in as host. */
  abstract claimRemote(
    origin: string,
    password: string,
    bootstrapToken: string | undefined,
    seat: HostSeat,
  ): Promise<Result<void, string>>;
}
