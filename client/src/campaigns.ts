// Saved session metadata and display name for join/host flows.
import type { Play } from "@shared/game/play.js";
import { SessionCatalog, type CatalogEntry } from "./app/SessionCatalog.js";
import { ShippedCatalog } from "./app/ShippedCatalog.js";
import type { ServerModEntry } from "./mods/types.js";

const PLAYER_NAME_KEY = "battlefront.player.displayName";

export type SavedCampaign = {
  id: string;
  play: Play;
  name: string;
  matchup: string;
  /** The galaxy's display name, or its id when this PC no longer has that galaxy. */
  galaxy: string;
  /** The campaign's mods; undefined for a save made before settings were stored. */
  mods?: readonly ServerModEntry[];
};

/** Hosted saves derived from the local session catalog. */
export function listSavedCampaigns(): SavedCampaign[] {
  return SessionCatalog.instance.listHostedSaves().map(toSavedCampaign);
}

/** Hosted saves of one mode: what that mode's Host existing or Resume may load. */
export function listSaves(play: Play): SavedCampaign[] {
  return SessionCatalog.instance.listSaves(play).map(toSavedCampaign);
}

/** The newest campaign this PC hosted in any mode, or undefined when there is none. */
export function lastHostedCampaign(): CatalogEntry | undefined {
  return SessionCatalog.instance.listHostedSaves()[0];
}

/** One catalog row as a save-list row. */
function toSavedCampaign(entry: CatalogEntry): SavedCampaign {
  return {
    id: entry.id,
    play: entry.play,
    name: entry.campaignName,
    matchup: entry.matchupLabel,
    galaxy: ShippedCatalog.instance.findGalaxy(entry.galaxyLabel)?.name ?? entry.galaxyLabel,
    ...(entry.savedSettings ? { mods: entry.savedSettings.mods } : {}),
  };
}

/** Default display name for /gc/join and joinCampaign. */
export function getPlayerDisplayName(): string {
  if (typeof localStorage !== "undefined") {
    const saved = localStorage.getItem(PLAYER_NAME_KEY);
    if (saved && saved.trim().length > 0) {
      return saved.trim();
    }
  }
  return "Player";
}

/** Display name captured at module load for legacy galaxy mocks. */
export const PLAYER_NAME = getPlayerDisplayName();

/** Persists the preferred display name locally. */
export function setPlayerDisplayName(name: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PLAYER_NAME_KEY, name.trim());
  } catch {
    /* ignore */
  }
}
