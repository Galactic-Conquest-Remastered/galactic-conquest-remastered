// Campaigns this player starred on this PC, by campaign id.
import type { TeamPlay } from "@shared/game/play.js";

const STORAGE_KEY = "battlefront.conquest.starred";

export type StarredCampaign = {
  matchID: string;
  /** The host's certificate pin; a listing must show the same one to count as this campaign. */
  fingerprint: string | null;
  name: string;
  play: TeamPlay;
  factionA: string;
  factionB: string;
};

/** Reads and writes the starred campaigns in localStorage. */
export class StarredCampaigns {
  private static _instance: StarredCampaigns | undefined;

  private constructor() {}

  /** Shared store. */
  static get instance(): StarredCampaigns {
    StarredCampaigns._instance ??= new StarredCampaigns();
    return StarredCampaigns._instance;
  }

  /** Every starred campaign, newest first. */
  list(): StarredCampaign[] {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
      return Array.isArray(stored) ? stored.filter(isStarred) : [];
    } catch {
      return [];
    }
  }

  /** The campaign's star, if it has one. */
  find(matchID: string): StarredCampaign | undefined {
    return this.list().find((star) => star.matchID === matchID);
  }

  /** Stars a campaign, replacing an earlier star on it. */
  add(star: StarredCampaign): void {
    this.write([star, ...this.list().filter((row) => row.matchID !== star.matchID)]);
  }

  /** Unstars a campaign. */
  remove(matchID: string): void {
    this.write(this.list().filter((star) => star.matchID !== matchID));
  }

  /** Saves the list; a browser without storage keeps none. */
  private write(rows: StarredCampaign[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
    } catch {
      // Storage is full or blocked: the star is not kept.
    }
  }
}

/** True when a stored value has every field of a star. */
function isStarred(value: unknown): value is StarredCampaign {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return ["matchID", "name", "factionA", "factionB"].every((key) => typeof row[key] === "string") && (typeof row.fingerprint === "string" || row.fingerprint === null) && (row.play === "coop" || row.play === "pvp");
}
