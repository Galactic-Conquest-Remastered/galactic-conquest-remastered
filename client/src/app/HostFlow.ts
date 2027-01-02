// Host path: spawn gc-master, join, have the shell claim the host seat, then open the socket; or load a saved campaign.
import { Result } from "true-myth/result";
import type { Play } from "@shared/game/play.js";
import { ConquestApi } from "../net/ConquestApi.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { HostClaim } from "../net/HostClaim.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { SeatVault } from "../net/SeatVault.js";
import { LocalSaves } from "./LocalSaves.js";
import type { CatalogEntry } from "./SessionCatalog.js";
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
  play: Play;
};

export type HostStartOptions = {
  /** A new campaign is PvP unless said otherwise; a loaded one keeps its own mode. */
  play?: Play;
  /** For a loaded campaign: a save it goes back to before the server serves it. */
  loadSave?: string;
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

  /** Loads a campaign this PC hosted from its save and reconnects its host seat. */
  static resume(
    draft: LobbyDraftSnapshot,
    saved: CatalogEntry,
    displayName: string = getPlayerDisplayName(),
    opts?: HostStartOptions,
  ): Promise<Result<HostStartResult, string>> {
    return HostFlow.instance.resume(draft, saved, displayName, opts);
  }

  /** Spawns the master from the lobby draft and connects the host seat. */
  async start(
    draft: LobbyDraftSnapshot,
    displayName: string,
    opts?: HostStartOptions,
  ): Promise<Result<HostStartResult, string>> {
    ListenHost.instance.clear();
    const bootstrapToken = generateBootstrapToken();
    const play = opts?.play ?? "pvp";
    // Each campaign owns its data dir, so host registration never collides.
    const booted = await bootMaster(draft, bootstrapToken, `./data/campaigns/${generateCampaignId()}`, play);
    if (booted.isErr) return Result.err(booted.error);
    const { master, joinCode, origin, joinPassword } = booted.value;
    const api = ConquestApi.forOrigin(origin);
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
      joinCode,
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

    return finishHosting(draft, session, { ...booted.value, displayName, play }, joined.value, draft);
  }

  /** Starts the master on the saved campaign's own data folder and reopens the stored host seat. */
  async resume(
    draft: LobbyDraftSnapshot,
    saved: CatalogEntry,
    displayName: string,
    opts?: HostStartOptions,
  ): Promise<Result<HostStartResult, string>> {
    ListenHost.instance.clear();
    const play = opts?.play ?? saved.play;
    const folder = await LocalSaves.instance.folderOf(saved.matchID);
    if (folder.isErr) return Result.err(folder.error);
    if (!folder.value) return Result.err("This campaign's save is no longer on this PC.");
    const credentials = saved.credentials || (await SeatVault.instance.credentials(saved.matchID, saved.playerID));
    if (!credentials) return Result.err("This PC no longer has the host seat for this campaign.");

    // The save's folder already has a registered host, so this token is never used.
    const booted = await bootMaster(draft, generateBootstrapToken(), `./data/campaigns/${folder.value}`, play, opts?.loadSave);
    if (booted.isErr) return Result.err(booted.error);
    const { master, joinCode, origin } = booted.value;
    // The server creates a fresh campaign when the save does not load; that is not the campaign the player picked.
    if (master.matchID !== saved.matchID) {
      await MasterServerHost.instance.stop();
      return Result.err("The campaign's save could not be loaded.");
    }

    const seat = { matchID: saved.matchID, playerID: saved.playerID, credentials };
    const opened = await ConquestSession.open({ serverUrl: origin, ...seat, displayName, joinCode });
    if (opened.isErr) {
      await MasterServerHost.instance.stop();
      return Result.err(opened.error);
    }
    const session = opened.value;
    if (!session.getSnapshot().localPlayer?.isHost) {
      session.dispose();
      await MasterServerHost.instance.stop();
      return Result.err("The saved seat is no longer this campaign's host.");
    }
    return finishHosting(draft, session, { ...booted.value, displayName, play }, seat);
  }
}

/** A started master and how players reach it. */
type BootedMaster = {
  master: MasterServerInfo;
  joinCode: string;
  /** Loopback origin this window talks to. */
  origin: string;
  joinPassword?: string;
};

/** Builds the launch config, starts the master on `dataDir`, and opens its EOS or Direct reach. */
async function bootMaster(
  draft: LobbyDraftSnapshot,
  bootstrapToken: string,
  dataDir: string,
  play: Play,
  loadSave?: string,
): Promise<Result<BootedMaster, string>> {
  const network = play === "singleplayer" ? undefined : draft.network;
  let config;
  try {
    config = HostLaunchConfigBuilder.instance.build({
      draft,
      bootstrapToken,
      dataDir,
      publicAddress: "127.0.0.1:0",
      port: 0,
      play,
      network,
      loadSave,
    });
  } catch (error) {
    return Result.err(error instanceof Error ? error.message : "Invalid campaign settings.");
  }

  const started = await MasterServerHost.instance.start(HostLaunchConfigBuilder.instance.toJson(config));
  if (started.isErr) return Result.err(started.error);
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
  return Result.ok({
    master,
    joinCode: joinCode.value,
    origin: serverOriginFromMaster(master),
    joinPassword: config.server.joinPassword,
  });
}

/** Records the hosted seat in the catalog, marks this PC the listen host, and lists a public EOS campaign. */
async function finishHosting(
  draft: LobbyDraftSnapshot,
  session: ConquestSession,
  hosted: BootedMaster & { displayName: string; play: Play },
  seat: { matchID: string; playerID: string; credentials: string },
  // The settings a new campaign started with; a loaded campaign keeps the ones already in the catalog.
  settings?: LobbyDraftSnapshot,
): Promise<Result<HostStartResult, string>> {
  const { master, joinCode, origin, displayName, play } = hosted;
  const network = play === "singleplayer" ? undefined : draft.network;
  const info = await ConquestApi.forOrigin(origin).info(seat.matchID);
  await SessionCatalog.instance.recordConnected({
    persist: { joinCode, serverOrigin: origin, ...seat, displayName, savedAt: Date.now() },
    role: "host",
    info: info.isOk ? info.value : undefined,
    ...(settings ? { settings } : {}),
    play,
    network,
  });

  ListenHost.instance.mark();
  if (network?.mode === "eos" && network.public && master.certFingerprint) {
    ListingPublisher.instance.start(session, {
      matchID: seat.matchID,
      fingerprint: master.certFingerprint,
      password: Boolean(draft.joinPassword),
      startedAt: Math.floor(Date.now() / 1000),
    });
  }
  return Result.ok({
    session,
    joinCode: play === "singleplayer" ? "" : joinCode,
    matchID: seat.matchID,
    master,
    play,
  });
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
