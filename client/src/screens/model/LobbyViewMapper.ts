// Maps the live CampaignView into lobby roster rows and campaign fact lines.
import type { FactionSummary, GalaxySummary } from "../../net/wire/http.js";
import type { Role, Side } from "../../net/wire/primitives.js";
import type { CampaignView } from "../../net/wire/view.js";
import {
  ModSyncLobbyViewMapper,
  type ModSyncLobbyInputs,
  type ModSyncLobbyView,
} from "../../mods/lobby/ModSyncLobbyViewMapper.js";
import type { ServerModEntry, SyncState } from "../../mods/types.js";
import { SettingsViewMapper } from "./SettingsViewMapper.js";

export type { FactionSummary, GalaxySummary, ModSyncLobbyView };

export type LobbyRosterRow = {
  id: string;
  name: string;
  side: Side | null;
  role: Role;
  connected: boolean;
  you: boolean;
  host: boolean;
  /** Mod sync for a playing seat in a campaign with mods; null for observers or when there are no mods. */
  sync: { synced: boolean; pct: number } | null;
};

export type LobbyCampaignFacts = {
  campaignName: string;
  matchupLabel: string;
  galaxyLabel: string;
  hostName: string;
  maxPlayers: number;
  playerCount: number;
};

/** Builds lobby UI rows from the viewer's CampaignView. */
export class LobbyViewMapper {
  private static _instance: LobbyViewMapper | undefined;

  private constructor() {}

  /** Shared lobby view mapper. */
  static get instance(): LobbyViewMapper {
    LobbyViewMapper._instance ??= new LobbyViewMapper();
    return LobbyViewMapper._instance;
  }

  /** Roster rows for side columns and observers, by name; offline seats are out of the game and not listed. */
  roster(view: CampaignView, viewerPlayerId: string): LobbyRosterRow[] {
    const total = view.settings.mods.length;
    return online(view)
      .map((row) => ({
        id: row.id,
        name: row.name,
        side: row.side,
        role: row.role,
        connected: row.connected,
        you: row.id === viewerPlayerId,
        host: row.isHost,
        sync:
          total > 0 && row.role === "player"
            ? {
                synced: !view.unsynced.includes(row.id),
                pct: Math.round(((row.modSync?.synced ?? 0) / total) * 100),
              }
            : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Headcount of connected players on one side. */
  sideCount(view: CampaignView, side: Side): number {
    return online(view).filter((row) => row.role === "player" && row.side === side).length;
  }

  /**
   * True when a side holds half of max players. Counts like the server: every seat before the start (a new seat is
   * offline until its socket opens), only connected ones after it.
   */
  sideFull(view: CampaignView, side: Side): boolean {
    const count = online(view).filter((row) => row.role === "player" && row.side === side).length;
    return count >= Math.floor(view.settings.maxPlayers / 2);
  }

  /** Campaign summary panel values for the lobby chrome. */
  campaignFacts(
    view: CampaignView,
    galaxies: readonly Pick<GalaxySummary, "id" | "name" | "planetCount">[],
    viewerPlayerId: string,
  ): LobbyCampaignFacts {
    const settings = view.settings;
    const galaxy = galaxies.find((row) => row.id === settings.galaxyId);
    const planetCount = galaxy?.planetCount ?? view.galaxy.planets.length;
    const galaxyName = galaxy?.name ?? view.galaxy.name;
    const [hostId, hostName] = view.host ?? [undefined, "—"];
    return {
      campaignName: settings.name,
      matchupLabel: `${view.factions.a.name} vs ${view.factions.b.name}`,
      galaxyLabel: SettingsViewMapper.instance.galaxyPickerLabel(galaxyName, planetCount),
      hostName: hostId === viewerPlayerId ? `${hostName} (you)` : hostName,
      maxPlayers: settings.maxPlayers,
      playerCount: online(view).length,
    };
  }

  /** Display name for a side slot. */
  factionName(view: CampaignView, side: Side): string {
    return view.factions[side].name;
  }

  /** Connected players (not the viewer) the server lists as not synced, with their downloaded/total counts. */
  unsyncedPlayers(view: CampaignView, viewerPlayerId: string): { id: string; name: string; synced: number; total: number }[] {
    const total = view.settings.mods.length;
    if (total === 0) return [];
    return online(view)
      .filter((row) => row.role === "player" && row.id !== viewerPlayerId && view.unsynced.includes(row.id))
      .map((row) => ({ id: row.id, name: row.name, synced: row.modSync?.synced ?? 0, total }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Joiner mod sync overlay rows and aggregate download stats. */
  modSyncView(
    serverMods: readonly ServerModEntry[],
    syncStates: readonly SyncState[],
    speedBytesPerSec?: number,
  ): ModSyncLobbyView {
    const inputs: ModSyncLobbyInputs = { serverMods, syncStates, speedBytesPerSec };
    return ModSyncLobbyViewMapper.instance.build(inputs);
  }
}

/** Seats with an open connection: an offline seat only remembers its side for a rejoin. */
function online(view: CampaignView): CampaignView["players"] {
  return view.players.filter((row) => row.connected);
}
