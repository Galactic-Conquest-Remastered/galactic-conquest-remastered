// Indexed history of hosted/joined sessions on this machine (display + resume).
import { DEFAULT_GALAXY_ID } from "@shared/galaxy/defaults.js";
import { playOf, type Play } from "@shared/game/play.js";
import { PLAYER_RANGE, type CampaignSettings } from "@shared/game/settings.js";
import type { Info as GcInfo } from "../net/wire/http.js";
import { ConquestApi } from "../net/ConquestApi.js";
import { SeatVault } from "../net/SeatVault.js";
import type { PersistedSession } from "../net/SessionStore.js";
import { parseHostNetwork, type HostNetwork } from "./HostNetwork.js";
import { ShippedCatalog } from "./ShippedCatalog.js";

const STORAGE_KEY = "battlefront.conquest.catalog";

export type CatalogEntry = PersistedSession & {
  id: string;
  role: "host" | "joiner";
  campaignName: string;
  matchupLabel: string;
  factions?: {
    a: { id: string; name: string };
    b: { id: string; name: string };
  };
  galaxyLabel: string;
  players: number;
  maxPlayers: number;
  turn: number;
  tag: "Hosted" | "Joined";
  /** Singleplayer, co-op or PvP. */
  play: Play;
  savedSettings?: CampaignSettings;
  /** Last hosting connection choice (EOS vs Direct + address/port) for re-hosting. */
  network?: HostNetwork;
};

/** What a connect records: the seat, its role, and what is known about the campaign. */
type ConnectedRecord = {
  persist: PersistedSession;
  role: "host" | "joiner";
  info?: GcInfo;
  settings?: CampaignSettings;
  /** Known by the host flow; used when the campaign info could not be fetched. */
  play?: Play;
  /** Hosting network config chosen when starting this campaign. */
  network?: HostNetwork;
};

function formatLegacyEra(era: string | undefined): string {
  if (era === "clone-wars") return "Galactic Republic vs Separatist Alliance";
  if (era === "sequel-trilogy") return "Resistance vs First Order";
  return "Rebel Alliance vs Galactic Empire";
}

/** Persists and lists prior session metadata for host/resume screens. */
export class SessionCatalog {
  private static _instance: SessionCatalog | undefined;
  private entries: CatalogEntry[] = [];

  private constructor() {
    this.entries = this.readDisk();
  }

  /** Shared session catalog. */
  static get instance(): SessionCatalog {
    SessionCatalog._instance ??= new SessionCatalog();
    return SessionCatalog._instance;
  }

  /** All entries newest-first. */
  list(): readonly CatalogEntry[] {
    return this.entries;
  }

  /** Entries suitable for Resume (any role with credentials). */
  listResumeMatches(): readonly CatalogEntry[] {
    return this.entries;
  }

  /** Hosted saves for HostSelect detail rows. */
  listHostedSaves(): readonly CatalogEntry[] {
    return this.entries.filter((entry) => entry.role === "host");
  }

  /** Hosted saves of one mode; a campaign is only ever hosted again in its own. */
  listSaves(play: Play): readonly CatalogEntry[] {
    return this.listHostedSaves().filter((entry) => entry.play === play);
  }

  /** Finds one catalog row by id. */
  find(id: string): CatalogEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  /** Upserts after a successful connect and refreshes display fields from the campaign info. */
  async recordConnected(opts: ConnectedRecord): Promise<CatalogEntry> {
    const info =
      opts.info ??
      (await this.fetchInfo(opts.persist.serverOrigin, opts.persist.matchID)) ??
      undefined;
    const previous = this.find(opts.persist.matchID);
    const fresh = this.toEntry(opts, info);
    const entry: CatalogEntry = {
      ...fresh,
      play: info?.play ?? opts.play ?? previous?.play ?? fresh.play,
      ...(fresh.savedSettings || !previous?.savedSettings ? {} : { savedSettings: previous.savedSettings }),
      ...(fresh.network || !previous?.network ? {} : { network: previous.network }),
      ...(opts.settings || !previous ? {} : { galaxyLabel: previous.galaxyLabel }),
    };
    SeatVault.instance.remember(entry.matchID, entry.playerID, entry.credentials);
    this.entries = [entry, ...this.entries.filter((row) => row.id !== entry.id)];
    this.writeDisk();
    return entry;
  }

  /** Renames a campaign in its row and in the settings a resume hosts it with. */
  rename(id: string, name: string): void {
    const campaignName = name.trim();
    this.entries = this.entries.map((entry) =>
      entry.id === id
        ? { ...entry, campaignName, ...(entry.savedSettings ? { savedSettings: { ...entry.savedSettings, name: campaignName } } : {}) }
        : entry,
    );
    this.writeDisk();
  }

  /** Removes one catalog row. */
  remove(id: string): void {
    this.entries = this.entries.filter((entry) => entry.id !== id);
    this.writeDisk();
  }

  /** Maps persisted seat data plus optional live info into a catalog row. */
  private toEntry(record: ConnectedRecord, info?: GcInfo): CatalogEntry {
    const { persist, role, settings } = record;
    const id = persist.matchID;
    const campaignName = info?.name ?? settings?.name ?? persist.displayName;
    const factions =
      info?.factions ??
      (settings?.factions
        ? {
            a: {
              id: settings.factions.a,
              name: ShippedCatalog.instance.factionName(settings.factions.a),
            },
            b: {
              id: settings.factions.b,
              name: ShippedCatalog.instance.factionName(settings.factions.b),
            },
          }
        : undefined);
    const matchupLabel = factions
      ? `${factions.a.name} vs ${factions.b.name}`
      : "Rebel Alliance vs Galactic Empire";
    const galaxyLabel = settings?.galaxyId ?? DEFAULT_GALAXY_ID;
    const play = info?.play ?? record.play ?? "pvp";
    const savedSettings = settings
      ? structuredClone({
          name: settings.name,
          factions: settings.factions,
          expandedMaps: settings.expandedMaps,
          galaxyId: settings.galaxyId,
          winCondition: settings.winCondition,
          maxPlayers: settings.maxPlayers,
          battleSize: settings.battleSize,
          lateJoin: settings.lateJoin,
          botFillTeams: settings.botFillTeams,
          botFillCapacity: settings.botFillCapacity,
          botAim: settings.botAim,
          enemyBotAim: settings.enemyBotAim,
          aiIncomePercent: settings.aiIncomePercent,
          allowAiReinforcements: settings.allowAiReinforcements,
          battleCheats: settings.battleCheats,
          shopEnabled: settings.shopEnabled,
          comebackAfterLosses: settings.comebackAfterLosses,
          mods: settings.mods,
          gameplay: settings.gameplay,
        })
      : undefined;
    return {
      ...persist,
      id,
      role,
      campaignName,
      matchupLabel,
      ...(factions ? { factions } : {}),
      galaxyLabel,
      players: info?.players ?? 0,
      maxPlayers: info?.max ?? settings?.maxPlayers ?? PLAYER_RANGE.max,
      turn: info?.phase === "lobby" ? 0 : 1,
      tag: role === "host" ? "Hosted" : "Joined",
      play,
      ...(savedSettings ? { savedSettings } : {}),
      ...(record.network ? { network: parseHostNetwork(record.network) } : {}),
    };
  }

  /** Campaign info for catalog refresh (best effort). */
  private async fetchInfo(origin: string, matchID: string): Promise<GcInfo | undefined> {
    const api = ConquestApi.forOrigin(origin);
    const result = await api.info(matchID);
    return result.isOk ? result.value : undefined;
  }

  /** Reads catalog JSON from localStorage, migrating legacy `era` entries cleanly. */
  private readDisk(): CatalogEntry[] {
    if (typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Array<
        Partial<CatalogEntry> & { era?: string; singleplayer?: boolean }
      >;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((row) => typeof row?.matchID === "string" && typeof row?.serverOrigin === "string" && typeof row?.playerID === "string")
        // App 0.1.1 stored `singleplayer` instead of `play`.
        .map(({ singleplayer, ...row }: Partial<CatalogEntry> & { era?: string; singleplayer?: boolean }) => ({
          ...(row as CatalogEntry),
          play: playOf({ play: row.play, singleplayer }),
          credentials: SeatVault.instance.peek(row.matchID as string, row.playerID as string) ?? "",
          matchupLabel: row.matchupLabel ?? formatLegacyEra(row.era),
        }));
    } catch {
      return [];
    }
  }

  /** Writes catalog JSON to localStorage. */
  private writeDisk(): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.entries.map((entry) => ({ ...entry, credentials: "" }))));
    } catch {
      /* ignore quota */
    }
  }
}
