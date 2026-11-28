// Host path: spawn gc-master, join, have the shell claim the host seat, then open the socket.
import { Result } from "true-myth/result";
import { ConquestApi } from "../net/ConquestApi.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { HostClaim } from "../net/HostClaim.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { appLog } from "./AppLog.js";
import { DirectReach } from "./DirectReach.js";
import { EosHost } from "./EosHost.js";
import type { HostNetwork } from "./HostNetwork.js";
import { HostLaunchConfigBuilder } from "./HostLaunchConfigBuilder.js";
import { ListingPublisher } from "./ListingPublisher.js";
import type { LobbyDraftSnapshot } from "./LocalLobbyDraft.js";
import { MasterServerHost } from "./MasterServerHost.js";
import type { MasterServerInfo } from "./MasterServerPort.js";
import { getPlayerDisplayName } from "../campaigns.js";
import { SessionCatalog } from "./SessionCatalog.js";
import { ListenHost } from "./ListenHost.js";

export type HostStartResult = {
  session: ConquestSession;
  joinCode: string;
  matchID: string;
  master: MasterServerInfo;
  singleplayer: boolean;
};

export type HostStartOptions = {
  singleplayer?: boolean;
};

/** Orchestrates self-hosted master startup and host seat connection. */
export class HostFlow {
  private static _instance: HostFlow | undefined;

  private constructor() {}

  /** Shared host flow coordinator. */
  static get instance(): HostFlow {
    HostFlow._instance ??= new HostFlow();
    return HostFlow._instance;
  }

  /** Spawns the master from the lobby draft and connects the host seat. */
  static start(
    draft: LobbyDraftSnapshot,
    displayName: string = getPlayerDisplayName(),
    opts?: HostStartOptions,
  ): Promise<Result<HostStartResult, string>> {
    return HostFlow.instance.start(draft, displayName, opts);
  }

  /** Spawns the master from the lobby draft and connects the host seat. */
  async start(
    draft: LobbyDraftSnapshot,
    displayName: string,
    opts?: HostStartOptions,
  ): Promise<Result<HostStartResult, string>> {
    ListenHost.instance.clear();
    const bootstrapToken = generateBootstrapToken();
    const singleplayer = opts?.singleplayer ?? false;
    const network = singleplayer ? undefined : draft.network;
    let config;
    try {
      config = HostLaunchConfigBuilder.instance.build({
        draft,
        bootstrapToken,
        // Each campaign owns its data dir, so host registration never collides.
        dataDir: `./data/campaigns/${generateCampaignId()}`,
        publicAddress: "127.0.0.1:0",
        port: 0,
        singleplayer,
        network,
      });
    } catch (error) {
      return Result.err(
        error instanceof Error ? error.message : "Invalid campaign settings.",
      );
    }

    const configJson = HostLaunchConfigBuilder.instance.toJson(config);
    const started = await MasterServerHost.instance.start(configJson);
    if (started.isErr) {
      return Result.err(started.error);
    }

    const master = started.value;
    const joinCode =
      network?.mode === "eos"
        ? await eosJoinCode(master)
        : network?.mode === "direct"
          ? await directJoinCode(master, network)
          : Result.ok<string, string>(master.joinCode);
    if (joinCode.isErr) {
      await MasterServerHost.instance.stop();
      return Result.err(joinCode.error);
    }
    const origin = serverOriginFromMaster(master);
    const api = ConquestApi.forOrigin(origin);
    const joinPassword = config.server.joinPassword;
    const joined = await api.join(master.matchID, {
      name: displayName,
      ...(joinPassword ? { password: joinPassword } : {}),
    });
    if (joined.isErr) {
      await MasterServerHost.instance.stop();
      return Result.err(joined.error.error.message);
    }

    // The shell generates, registers and keeps the host password; it never reaches this page.
    const claimed = await HostClaim.instance.claimLocal(origin, bootstrapToken, {
      matchID: joined.value.matchID,
      playerID: joined.value.playerID,
      credentials: joined.value.credentials,
    });
    if (claimed.isErr) {
      await MasterServerHost.instance.stop();
      return Result.err(claimed.error);
    }

    const opened = await ConquestSession.open({
      serverUrl: origin,
      matchID: joined.value.matchID,
      playerID: joined.value.playerID,
      credentials: joined.value.credentials,
      displayName,
      joinCode: joinCode.value,
    });
    if (opened.isErr) {
      await MasterServerHost.instance.stop();
      return Result.err(opened.error);
    }
    const session = opened.value;

    // The server ignores `mods` in its starting config, so the draft's mod list goes in as a command.
    if (draft.mods.length > 0) {
      const sent = await session.commands.setMods([...draft.mods]);
      if (sent.isErr) {
        session.dispose();
        await MasterServerHost.instance.stop();
        return Result.err(`Could not set the campaign mods: ${sent.error.kind}`);
      }
    }

    const info = await api.info(joined.value.matchID);
    await SessionCatalog.instance.recordConnected({
      persist: {
        joinCode: joinCode.value,
        serverOrigin: origin,
        matchID: joined.value.matchID,
        playerID: joined.value.playerID,
        credentials: joined.value.credentials,
        displayName,
        savedAt: Date.now(),
      },
      role: "host",
      info: info.isOk ? info.value : undefined,
      settings: draft,
      singleplayer,
      network: singleplayer ? undefined : draft.network,
    });

    ListenHost.instance.mark();
    if (network?.mode === "eos" && network.public && master.certFingerprint) {
      ListingPublisher.instance.start(session, {
        matchID: joined.value.matchID,
        fingerprint: master.certFingerprint,
        password: Boolean(draft.joinPassword),
        startedAt: Math.floor(Date.now() / 1000),
      });
    }
    return Result.ok({
      session,
      joinCode: singleplayer ? "" : joinCode.value,
      matchID: joined.value.matchID,
      master,
      singleplayer,
    });
  }
}

/** Starts EOS relay hosting for the master and builds its `eos:` join code, which holds no IP. */
async function eosJoinCode(master: MasterServerInfo): Promise<Result<string, string>> {
  if (!master.certFingerprint) {
    return Result.err("The campaign server started without TLS, so it cannot be shared over EOS.");
  }
  const peer = await EosHost.instance.open(master.port);
  if (peer.isErr) return Result.err(peer.error);
  try {
    return Result.ok(
      JoinCodes.instance.formatEos({ peer: peer.value, matchID: master.matchID, fingerprint: master.certFingerprint }),
    );
  } catch (error) {
    return Result.err(error instanceof Error ? error.message : "Could not build the EOS join code.");
  }
}

/** Opens the router for Direct players and builds a join code from every address found on this PC. */
async function directJoinCode(
  master: MasterServerInfo,
  network: Extract<HostNetwork, { mode: "direct" }>,
): Promise<Result<string, string>> {
  if (!master.certFingerprint) {
    return Result.err("The campaign server started without TLS, so it cannot be shared directly.");
  }
  const reach = await DirectReach.instance.open(network.port);
  const found = reach.isOk ? reach.value : { addresses: [], notes: [reach.error] };
  for (const note of found.notes) appLog("info", "direct", note);
  const [first, ...rest] = found.addresses;
  if (!first) {
    return Result.err(`Players have no address to reach this PC. ${found.notes.join(" ")} Use EOS relay instead.`);
  }
  try {
    return Result.ok(
      JoinCodes.instance.format({ publicAddress: first, alternates: rest, matchID: master.matchID, fingerprint: master.certFingerprint }),
    );
  } catch (error) {
    return Result.err(error instanceof Error ? error.message : "Could not build the join code.");
  }
}

/** Derives fetch/socket origin from master start metadata. */
function serverOriginFromMaster(master: MasterServerInfo): string {
  if (master.localOrigin && master.localOrigin.trim().length > 0) {
    return master.localOrigin.replace(/\/+$/, "");
  }
  const address = master.publicAddress.trim();
  if (address.startsWith("http://") || address.startsWith("https://")) {
    return address.replace(/\/+$/, "");
  }
  return `http://${address.replace(/\/+$/, "")}`;
}

/** Generates a short unique folder id for one campaign's data dir. */
function generateCampaignId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Generates a bootstrap token for auth.bootstrapToken in host config. */
function generateBootstrapToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
