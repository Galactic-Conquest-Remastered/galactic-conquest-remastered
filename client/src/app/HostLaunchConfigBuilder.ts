// Builds the gc-master launch config JSON from the local lobby draft (never log output).
import { CampaignSettingsSchema, type CampaignSettings } from "@shared/game/settings.js";
import type { Play } from "@shared/game/play.js";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { directNetworkProblem, type HostNetwork } from "./HostNetwork.js";
import type { LobbyDraftSnapshot } from "./LocalLobbyDraft.js";

export type HostLaunchBuildInput = {
  draft: LobbyDraftSnapshot;
  bootstrapToken: string;
  dataDir?: string;
  publicAddress?: string;
  port?: number;
  /** Omitted hosts PvP. */
  play?: Play;
  /** How players reach the master; omitted keeps it plain HTTP on loopback (singleplayer, dev). */
  network?: HostNetwork;
  /** A save of the campaign in `dataDir` for the server to go back to before serving it. */
  loadSave?: string;
};

/** The gc-master `ServerConfig` fields a local host sets; gc-master validates the whole file and refuses unknown keys. */
export type HostLaunchConfig = {
  server: { host: string; port: number; publicAddress: string; tls?: boolean; joinPassword?: string };
  dataDir: string;
  loadSave?: string;
  galaxies: { userDir: string };
  factions: { userDir: string };
  auth: { bootstrapToken: string };
  campaign: CampaignSettings;
  hosting: { mode: "local"; play: Play };
  kyber: { enabled: boolean; maxPlayers: number };
};

/** Turns lobby draft fields into the server launch config. */
export class HostLaunchConfigBuilder {
  private static _instance: HostLaunchConfigBuilder | undefined;

  private constructor() {}

  /** Shared config builder. */
  static get instance(): HostLaunchConfigBuilder {
    HostLaunchConfigBuilder._instance ??= new HostLaunchConfigBuilder();
    return HostLaunchConfigBuilder._instance;
  }

  /** Builds the launch config from a lobby draft; throws when the draft's settings are invalid. */
  build(input: HostLaunchBuildInput): HostLaunchConfig {
    const parsed = CampaignSettingsSchema.safeParse({ ...shippedDefaults, ...input.draft });
    if (!parsed.success) {
      const lines = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
      throw new Error(`Invalid host launch config:\n${lines.join("\n")}`);
    }
    return {
      server: {
        ...this.bind(input),
        ...(input.draft.joinPassword ? { joinPassword: input.draft.joinPassword } : {}),
      },
      dataDir: input.dataDir ?? "./data",
      ...(input.loadSave ? { loadSave: input.loadSave } : {}),
      // User-made galaxies and factions are shared by every campaign.
      galaxies: { userDir: "./data/galaxies" },
      factions: { userDir: "./data/factions" },
      auth: { bootstrapToken: input.bootstrapToken },
      campaign: parsed.data,
      hosting: { mode: "local", play: input.play ?? "pvp" },
      // The host's own game is the server. No Docker and no Battlefront mount.
      kyber: { enabled: true, maxPlayers: 64 },
    };
  }

  /** Where gc-master listens: loopback TLS behind EOS, every IPv6 and IPv4 interface for Direct, else plain loopback. */
  private bind(input: HostLaunchBuildInput): Pick<HostLaunchConfig["server"], "host" | "port" | "publicAddress" | "tls"> {
    const network = input.network;
    if (network?.mode === "eos") {
      // TLS even on loopback: the joiner's app runs it end to end through Epic's relays.
      return { host: "127.0.0.1", port: 0, publicAddress: "127.0.0.1:0", tls: true };
    }
    if (network?.mode === "direct") {
      const problem = directNetworkProblem(network);
      if (problem) throw new Error(`Invalid host launch config:\nnetwork: ${problem}`);
      // A public bind turns TLS on. The join code is built after the router is opened, so this address only names the certificate.
      return { host: "::", port: network.port, publicAddress: `localhost:${network.port}` };
    }
    const port = input.port ?? 0;
    return { host: "127.0.0.1", port, publicAddress: input.publicAddress ?? `127.0.0.1:${port}` };
  }

  /** Serializes validated config for the Tauri stdin pipe. */
  toJson(config: HostLaunchConfig): string {
    return JSON.stringify(config);
  }
}
