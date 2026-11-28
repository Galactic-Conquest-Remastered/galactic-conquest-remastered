// Injectable time, role checks, and content libraries for moves and setup.
import type { FactionLibrary } from "../faction/library.js";
import type { GalaxyLibrary } from "../galaxy/library.js";
import { galaxySupportsCapitals } from "../galaxy/schema.js";
import { BundledEraLockCatalog } from "../mods/bundledEraLocks.js";
import type { CampaignSettings } from "./settings.js";

/** Swappable deps for the master server and unit tests. */
export abstract class GameDeps {
  /** True when the player may run host admin moves. */
  abstract isAdmin(playerID: string): boolean;

  /** True when the player is the internal system actor. */
  abstract isSystem(playerID: string): boolean;

  /** Wall-clock millis for turn deadlines. */
  abstract now(): number;

  /** True only when a deps class says so; the safe default keeps the mod list fixed. */
  modsEditable(): boolean {
    return false;
  }

  /** True when the campaign runs locally with an AI opponent instead of a second human team. */
  isSingleplayer(): boolean {
    return false;
  }

  /** Galaxy definitions loaded at server startup. */
  abstract galaxyLibrary(): GalaxyLibrary;

  /** Faction definitions loaded at server startup. */
  abstract factionLibrary(): FactionLibrary;

  /** Error text when a galaxy id is not in the library. */
  validateGalaxyId(galaxyId: string): string | undefined {
    if (this.galaxyLibrary().has(galaxyId)) {
      return undefined;
    }
    const available = this.galaxyLibrary()
      .list()
      .map((row) => row.id)
      .join(", ");
    return `Unknown galaxy "${galaxyId}"; available: ${available || "(none)"}`;
  }

  /** Error text when a faction id is not in the library. */
  validateFactionId(factionId: string): string | undefined {
    if (this.factionLibrary().has(factionId)) {
      return undefined;
    }
    const available = this.factionLibrary()
      .list()
      .map((row) => row.id)
      .join(", ");
    return `Unknown faction "${factionId}"; available: ${available || "(none)"}`;
  }

  /** Error text when side factions are invalid or identical. */
  validateFactionsPair(factions: CampaignSettings["factions"]): string | undefined {
    const aErr = this.validateFactionId(factions.a);
    if (aErr) return aErr;
    const bErr = this.validateFactionId(factions.b);
    if (bErr) return bErr;
    if (factions.a === factions.b) {
      return `Side A and Side B must use different factions ("${factions.a}" selected for both)`;
    }
    return undefined;
  }

  /** Error text when capital win is chosen on a map without both capitals. */
  validateWinConditionForGalaxy(
    settings: Pick<CampaignSettings, "winCondition" | "galaxyId"> & {
      factions?: CampaignSettings["factions"];
    },
  ): string | undefined {
    if (settings.winCondition !== "capital") {
      return undefined;
    }
    const galaxy = this.galaxyLibrary().get(settings.galaxyId);
    if (galaxy != null && !galaxySupportsCapitals(galaxy, settings.factions)) {
      return `Win condition "capital" requires a galaxy with both side capitals; "${settings.galaxyId}" does not support capitals`;
    }
    return undefined;
  }

  /** Error text when any planet or orbit battle in the galaxy has no playable option or fallback for the active EraLock mod (CO-OP counts only in singleplayer). */
  validateGalaxyCoverage(settings: Pick<CampaignSettings, "galaxyId" | "factions">): string | undefined {
    const galaxy = this.galaxyLibrary().get(settings.galaxyId);
    if (!galaxy) return undefined;
    const issues = BundledEraLockCatalog.instance.validateGalaxyMatchup(
      galaxy,
      settings.factions.a,
      settings.factions.b,
      this.isSingleplayer(),
    );
    if (issues.length === 0) return undefined;
    return `Galaxy "${galaxy.name}" is incompatible with ${settings.factions.a} vs ${settings.factions.b}: ${issues.join("; ")}`;
  }

  /** Validates galaxy, faction matchup, win condition, and EraLock coverage against loaded libraries. */
  validateCampaignSettings(settings: CampaignSettings): string | undefined {
    const galaxyErr = this.validateGalaxyId(settings.galaxyId);
    if (galaxyErr) {
      return galaxyErr;
    }
    const factionsErr = this.validateFactionsPair(settings.factions);
    if (factionsErr) {
      return factionsErr;
    }
    const coverageErr = this.validateGalaxyCoverage(settings);
    if (coverageErr) {
      return coverageErr;
    }
    return this.validateWinConditionForGalaxy(settings);
  }
}
