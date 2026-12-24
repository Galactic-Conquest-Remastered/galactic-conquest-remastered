// Resume path: reload persisted seat credentials and reconnect the socket.
import { Result } from "true-myth/result";
import { CampaignTransport, DisabledTlsProxy } from "../net/CampaignTransport.js";
import { ConquestApi } from "../net/ConquestApi.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { SeatVault } from "../net/SeatVault.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { MasterServerHost } from "./MasterServerHost.js";
import { SessionStore, type PersistedSession } from "../net/SessionStore.js";
import { SessionCatalog } from "./SessionCatalog.js";
import { JoinProbe } from "./JoinProbe.js";
import { OUTDATED } from "../net/version.js";
import { TauriTlsProxyPort } from "./TauriTlsProxyPort.js";

export type ResumeResult = {
  session: ConquestSession;
  joinCode: string;
  campaignName: string;
  role: "host" | "joiner";
};

/** Reconnects to a saved session on this machine. */
export class ResumeFlow {
  private static _instance: ResumeFlow | undefined;

  private constructor() {}

  /** Shared resume flow coordinator. */
  static get instance(): ResumeFlow {
    ResumeFlow._instance ??= new ResumeFlow();
    return ResumeFlow._instance;
  }

  /** Reconnects using the last SessionStore record. */
  async reconnectLast(
    displayName: string,
  ): Promise<Result<ResumeResult, string>> {
    const last = SessionStore.instance.load();
    if (!last) {
      return Result.err("No saved session on this machine.");
    }
    return this.reconnectPersisted(last, displayName);
  }

  /** Reconnects using a catalog entry id (match id). */
  async reconnectCatalogId(
    catalogId: string,
    displayName: string,
  ): Promise<Result<ResumeResult, string>> {
    const row = SessionCatalog.instance.find(catalogId);
    if (!row) {
      return Result.err("Saved session not found.");
    }
    return this.reconnectPersisted(row, displayName, row.role);
  }

  /** Desktop pin proxy, or a port that refuses pinned codes. */
  private transport(): CampaignTransport {
    const proxy = TauriTlsProxyPort.available()
      ? TauriTlsProxyPort.instance
      : new DisabledTlsProxy();
    return new CampaignTransport(proxy);
  }

  /** The loopback origin of this machine's running master for `matchID`, so a host never dials itself over EOS. */
  private async runningMasterOrigin(matchID: string): Promise<string | null> {
    const status = await MasterServerHost.instance.status();
    const info = status.running ? status.info : undefined;
    return info?.matchID === matchID && info.localOrigin ? info.localOrigin : null;
  }

  /** Reopens a pinned proxy when the saved code carries a fingerprint. */
  private async originFor(persist: PersistedSession): Promise<Result<string, string>> {
    const code = persist.joinCode?.trim() ?? "";
    if (code.length === 0) return Result.ok(persist.serverOrigin);
    if (!JoinCodes.instance.isEos(code) && !hasPin(code)) return Result.ok(persist.serverOrigin);
    const resolved = await this.transport().resolve(code);
    if (resolved.isErr) return Result.err(resolved.error);
    return Result.ok(resolved.value.origin);
  }

  /** Opens a socket with stored credentials; the server already remembers the seat and its host status. */
  private async reconnectPersisted(
    persist: PersistedSession,
    displayName: string,
    roleHint?: "host" | "joiner",
  ): Promise<Result<ResumeResult, string>> {
    const catalogRow = SessionCatalog.instance.find(persist.matchID);
    const role = roleHint ?? catalogRow?.role ?? "joiner";
    const local = role === "host" ? await this.runningMasterOrigin(persist.matchID) : null;
    const origin = local ? Result.ok<string, string>(local) : await this.originFor(persist);
    if (origin.isErr) return Result.err(origin.error);
    const api = ConquestApi.forOrigin(origin.value);
    const healthy = await api.health();
    if (!healthy) {
      return Result.err("That campaign server is not reachable.");
    }
    if (role === "joiner" && (await JoinProbe.instance.predatesVersionCheck(api, persist.matchID))) {
      return Result.err(OUTDATED.host.detail);
    }

    const credentials = persist.credentials || (await SeatVault.instance.credentials(persist.matchID, persist.playerID));
    if (!credentials) {
      return Result.err("This PC no longer has the seat for that campaign. Join it again with its code.");
    }
    const opened = await ConquestSession.open({
      serverUrl: origin.value,
      matchID: persist.matchID,
      playerID: persist.playerID,
      credentials,
      displayName: displayName || persist.displayName,
      joinCode: persist.joinCode,
    });
    if (opened.isErr) return Result.err(opened.error);
    const session = opened.value;

    const info = await api.info(persist.matchID);
    const campaignName = info.isOk
      ? info.value.name
      : (catalogRow?.campaignName ?? persist.matchID);

    await SessionCatalog.instance.recordConnected({
      persist: {
        ...persist,
        serverOrigin: origin.value,
        displayName: displayName || persist.displayName,
        savedAt: Date.now(),
      },
      role,
      info: info.isOk ? info.value : undefined,
    });

    return Result.ok({
      session,
      joinCode: persist.joinCode ?? `${persist.serverOrigin}/${persist.matchID}`,
      campaignName,
      role,
    });
  }
}

/** True when an address join code carries a certificate pin. */
function hasPin(code: string): boolean {
  const parsed = JoinCodes.instance.parse(code);
  return parsed.ok && parsed.value.fingerprint !== null;
}
