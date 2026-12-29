// Pre-start host campaign settings draft (local until lobby Start spawns master).
import { useSyncExternalStore } from "react";
import type { CampaignSettings } from "@shared/game/settings.js";
import { CampaignSettingsSchema, snapPlayerCap, upgradeRetiredSettings } from "@shared/game/settings.js";
import { mergeGameplay, type GameplayConfig } from "@shared/gameplay/schema.js";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { DEFAULT_HOST_NETWORK, parseHostNetwork, type HostNetwork } from "./HostNetwork.js";
import {
  ShippedCatalog,
  type ClassicMatchupPreset,
  type ShippedFactionOption,
} from "./ShippedCatalog.js";

export type LobbyDraftSnapshot = CampaignSettings & {
  /** Optional gate for POST /gc/join on the spawned master. */
  joinPassword?: string;
  /** How players reach this campaign; singleplayer ignores it. */
  network: HostNetwork;
};

export type LobbyDraftPatch = Partial<Omit<LobbyDraftSnapshot, "gameplay" | "factions">> & {
  factions?: Partial<CampaignSettings["factions"]>;
  gameplay?: unknown;
};

const DEFAULT_CAMPAIGN = CampaignSettingsSchema.parse({
  ...shippedDefaults,
  name: "New campaign",
});

const DEFAULT_DRAFT: LobbyDraftSnapshot = {
  ...DEFAULT_CAMPAIGN,
  network: DEFAULT_HOST_NETWORK,
};

/** Planning timer of a new singleplayer campaign: none, since nobody waits on the player (the server ignores the setting there too). */
const SINGLEPLAYER_TURN_SECONDS = 0;

/** In-memory draft store with useSyncExternalStore subscription. */
export class LocalLobbyDraft {
  private static _instance: LocalLobbyDraft | undefined;
  private snapshot: LobbyDraftSnapshot;
  private readonly listeners = new Set<() => void>();

  private constructor() {
    this.snapshot = structuredClone(DEFAULT_DRAFT);
  }

  /** Shared lobby draft store. */
  static get instance(): LocalLobbyDraft {
    LocalLobbyDraft._instance ??= new LocalLobbyDraft();
    return LocalLobbyDraft._instance;
  }

  /** Resets the draft for a new host lobby. */
  reset(name = "New campaign"): void {
    this.snapshot = {
      ...structuredClone(DEFAULT_DRAFT),
      name,
    };
    this.emit();
  }

  /** Resets the draft with singleplayer defaults (max bot fill on player team, reinforcements enabled, no turn timer, shared stock like multiplayer). */
  resetSingleplayer(name = "New campaign"): void {
    this.snapshot = {
      ...structuredClone(DEFAULT_DRAFT),
      name,
      gameplay: {
        ...structuredClone(DEFAULT_DRAFT.gameplay),
        turnSeconds: SINGLEPLAYER_TURN_SECONDS,
      },
      botFillTeams: false,
      botFillCapacity: true,
      allowAiReinforcements: true,
    };
    this.emit();
  }

  /** Merges a partial campaign patch into the draft. */
  patch(partial: LobbyDraftPatch): void {
    const { joinPassword, network, gameplay, factions, ...rest } = partial;
    const nextGameplay: GameplayConfig =
      gameplay !== undefined
        ? mergeGameplay(this.snapshot.gameplay, gameplay)
        : this.snapshot.gameplay;
    const nextFactions =
      factions !== undefined
        ? { ...this.snapshot.factions, ...factions }
        : this.snapshot.factions;
    const merged = {
      ...this.snapshot,
      ...rest,
      factions: nextFactions,
      gameplay: nextGameplay,
      mods: partial.mods ?? this.snapshot.mods,
    };
    const campaign = CampaignSettingsSchema.parse({
      ...shippedDefaults,
      ...merged,
      factions: nextFactions,
      gameplay: nextGameplay,
    });
    this.snapshot = {
      ...campaign,
      joinPassword:
        joinPassword !== undefined
          ? joinPassword.trim().length > 0
            ? joinPassword.trim()
            : undefined
          : this.snapshot.joinPassword,
      network: network ?? this.snapshot.network,
    };
    this.emit();
  }

  /** Loads campaign fields from a saved catalog row; older rows get the current settings, EOS, and a player cap in range. */
  loadFromCampaignSettings(
    settings: Partial<CampaignSettings> & { name: string; network?: unknown },
  ): void {
    const { network, ...campaignFields } = settings;
    const merged = CampaignSettingsSchema.parse({
      ...shippedDefaults,
      ...upgradeRetiredSettings(campaignFields),
      ...(campaignFields.maxPlayers !== undefined
        ? { maxPlayers: snapPlayerCap(campaignFields.maxPlayers) }
        : {}),
    });
    this.snapshot = {
      ...merged,
      joinPassword: this.snapshot.joinPassword,
      network: parseHostNetwork(network),
    };
    this.emit();
  }

  /** Replaces gameplay with a full imported config. */
  importGameplay(config: GameplayConfig): void {
    this.patch({ gameplay: config });
  }

  /** Returns the current draft snapshot. */
  getSnapshot(): LobbyDraftSnapshot {
    return this.snapshot;
  }

  /** Registers a React external-store listener. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Shipped galaxy options for settings UI. */
  galaxyOptions() {
    return ShippedCatalog.instance.listGalaxies();
  }

  /** Shipped faction options for side pickers. */
  factionOptions(): readonly ShippedFactionOption[] {
    return ShippedCatalog.instance.listFactions();
  }

  /** Classic two-faction quick-pick presets. */
  matchupPresets(): readonly ClassicMatchupPreset[] {
    return ShippedCatalog.instance.listMatchupPresets();
  }

  /** Notifies subscribers after a state change. */
  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** React hook for the host pre-start campaign draft. */
export function useLobbyDraft(): LobbyDraftSnapshot {
  const store = LocalLobbyDraft.instance;
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.getSnapshot(),
    () => store.getSnapshot(),
  );
}
