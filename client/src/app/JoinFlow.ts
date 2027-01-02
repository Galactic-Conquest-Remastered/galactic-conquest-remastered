// Joiner path: parse join code, reopen this PC's seat in that campaign or POST /v1/campaigns/:id/join, open the socket.
import { Result } from "true-myth/result";
import { ConquestApi } from "../net/ConquestApi.js";
import { CampaignTransport, DisabledTlsProxy } from "../net/CampaignTransport.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { HostClaim } from "../net/HostClaim.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { SeatVault } from "../net/SeatVault.js";
import { appLog } from "./AppLog.js";
import { JoinProbe } from "./JoinProbe.js";
import { ListenHost } from "./ListenHost.js";
import { SessionCatalog } from "./SessionCatalog.js";
import { TauriTlsProxyPort } from "./TauriTlsProxyPort.js";
import { OUTDATED, outdatedFromCode } from "../net/version.js";

export type JoinInput = {
  joinCode: string;
  displayName: string;
  password?: string;
  /** Host access to a remote server: log in as its host, registering first when a bootstrap token is given. */
  hostAccess?: HostAccess;
};

export type HostAccess = {
  password: string;
  /** Only the first time: the server's bootstrap token, which registers this password as the host's. */
  bootstrapToken?: string;
};

/** A seat's identity in one campaign. */
type Seat = { matchID: string; playerID: string; credentials: string };

export type JoinResult = {
  session: ConquestSession;
  joinCode: string;
  campaignName: string;
  legacyUnpinned: boolean;
};

/** Connects a joiner from a pasted join code. */
export class JoinFlow {
  private static _instance: JoinFlow | undefined;

  private constructor() {}

  /** Shared join flow coordinator. */
  static get instance(): JoinFlow {
    JoinFlow._instance ??= new JoinFlow();
    return JoinFlow._instance;
  }

  /** Desktop pin proxy, or a port that refuses pinned codes. */
  private transport(): CampaignTransport {
    const proxy = TauriTlsProxyPort.available()
      ? TauriTlsProxyPort.instance
      : new DisabledTlsProxy();
    return new CampaignTransport(proxy);
  }

  /** Has the shell register the host password (when a bootstrap token is given) and log this seat in as host. */
  private claimHost(
    api: ConquestApi,
    seat: { matchID: string; playerID: string; credentials: string },
    access: HostAccess,
  ): Promise<Result<void, string>> {
    return HostClaim.instance.claimRemote(api.origin, access.password, access.bootstrapToken, seat);
  }

  /** Parses the join code, allocates a seat, and opens the socket session. */
  async connect(input: JoinInput): Promise<Result<JoinResult, string>> {
    ListenHost.instance.clear();
    const resolved = await this.transport().resolve(input.joinCode.trim());
    if (resolved.isErr) {
      appLog("warn", "join", `join code not usable: ${resolved.error}`);
      return Result.err(resolved.error);
    }
    const endpoint = resolved.value;

    const reachable = await JoinProbe.instance.isReachable(endpoint.origin);
    if (!reachable) {
      appLog("warn", "join", "the campaign server did not answer the join check; see the proxy and eos lines");
      return Result.err("Could not reach that campaign server.");
    }

    const api = ConquestApi.forOrigin(endpoint.origin);
    if (await JoinProbe.instance.predatesVersionCheck(api, endpoint.matchID)) return Result.err(OUTDATED.host.detail);
    // A returning player gets their own seat back (side, rank, votes) instead of a new one.
    const saved = input.hostAccess ? undefined : await this.savedSeat(input.joinCode);
    if (saved) {
      const reopened = await this.openSeat(api, endpoint, input, saved);
      if (reopened.isOk || !ConquestSession.refusedSeat(reopened.error)) return reopened;
    }

    const joined = await api.join(endpoint.matchID, {
      name: input.displayName,
      ...(input.password ? { password: input.password } : {}),
    });
    if (joined.isErr) {
      const behind = outdatedFromCode(joined.error.error.code);
      return Result.err(behind ? OUTDATED[behind].detail : joined.error.error.message);
    }

    if (input.hostAccess) {
      const hosted = await this.claimHost(api, joined.value, input.hostAccess);
      if (hosted.isErr) return Result.err(hosted.error);
    }

    return this.openSeat(api, endpoint, input, joined.value);
  }

  /**
   * This PC's saved joiner seat in the campaign `joinCode` reaches, if its credentials are still known. The certificate
   * pin must match too: the seat token is never sent to another host that only copied the campaign id.
   */
  private async savedSeat(joinCode: string): Promise<Seat | undefined> {
    const matchID = JoinCodes.instance.identity(joinCode)?.matchID;
    const row = matchID ? SessionCatalog.instance.find(matchID) : undefined;
    if (row?.role !== "joiner" || (row.joinCode && !JoinCodes.instance.sameCampaign(row.joinCode, joinCode))) return undefined;
    const credentials = row.credentials || (await SeatVault.instance.credentials(row.matchID, row.playerID));
    return credentials ? { matchID: row.matchID, playerID: row.playerID, credentials } : undefined;
  }

  /** Opens the socket for `seat` and records it so the player can resume or rejoin it. */
  private async openSeat(
    api: ConquestApi,
    endpoint: { origin: string; legacyUnpinned: boolean },
    input: JoinInput,
    seat: Seat,
  ): Promise<Result<JoinResult, string>> {
    const opened = await ConquestSession.open({
      serverUrl: endpoint.origin,
      matchID: seat.matchID,
      playerID: seat.playerID,
      credentials: seat.credentials,
      displayName: input.displayName,
      joinCode: input.joinCode.trim(),
    });
    if (opened.isErr) return Result.err(opened.error);
    const session = opened.value;

    const info = await api.info(seat.matchID);
    const campaignName = info.isOk ? info.value.name : input.joinCode.trim();
    await SessionCatalog.instance.recordConnected({
      persist: {
        joinCode: input.joinCode.trim(),
        serverOrigin: endpoint.origin,
        matchID: seat.matchID,
        playerID: seat.playerID,
        credentials: seat.credentials,
        displayName: input.displayName,
        savedAt: Date.now(),
      },
      role: "joiner",
      info: info.isOk ? info.value : undefined,
    });

    return Result.ok({
      session,
      joinCode: input.joinCode.trim(),
      campaignName,
      legacyUnpinned: endpoint.legacyUnpinned,
    });
  }
}
