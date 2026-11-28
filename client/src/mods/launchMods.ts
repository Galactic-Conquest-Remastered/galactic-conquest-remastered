// Builds the `mods` argument the shell takes on launch_match and kyber_join_server, and reads its missing-mod errors.
import { Result } from "true-myth";
import { BundledEraLockCatalog } from "@shared/mods/bundledEraLocks.js";
import type { IsCosmeticMod } from "./catalog/catalogEntries.js";
import { catalogModKey, sameModList, campaignMods, type ModCatalog } from "./catalog/ModCatalogStore.js";
import type { CatalogMod, ModIdentity, ServerModEntry } from "./types.js";

export type LaunchModsArgs = { mods?: ModIdentity[] };

/** Prefix the shell puts on the error when the mods folder lacks a server mod. */
export const MISSING_MODS_PREFIX = "Missing mods:";

/**
 * This player's load list before EraLock: the synced server mods plus the client-side mods of their picked
 * collection that are installed on this PC. When the pick is the collection the synced list came from (the host),
 * the collection's own order is kept. A singleplayer campaign's list also holds mods without a Nexus link.
 */
export function playerLaunchMods(
  shared: readonly ServerModEntry[],
  picked: ModCatalog | undefined,
  isCosmetic: IsCosmeticMod,
  singleplayer = false,
): CatalogMod[] {
  if (!picked) return [...shared];
  const sharedKeys = new Set(shared.map(catalogModKey));
  // A client row loads only when this PC has it installed as a cosmetic mod; a missing one is skipped, not an error.
  const client = (mod: CatalogMod) => isCosmetic(mod);
  if (sameModList(campaignMods(picked.mods, isCosmetic, singleplayer), shared)) {
    return picked.mods.filter((mod) => sharedKeys.has(catalogModKey(mod)) || client(mod));
  }
  return [...shared, ...picked.mods.filter((mod) => client(mod) && !sharedKeys.has(catalogModKey(mod)))];
}

/** Name and version only, in load order, appending the matchup's bundled EraLock mod when the campaign plays expanded maps. */
export function launchModList(
  mods: readonly ModIdentity[] | undefined,
  factions?: { a: { id: string } | string; b: { id: string } | string },
  expandedMaps = false,
): ModIdentity[] {
  const out = (mods ?? []).map((m) => ({ name: m.name, version: m.version }));
  if (factions && expandedMaps) {
    const a = typeof factions.a === "string" ? factions.a : factions.a.id;
    const b = typeof factions.b === "string" ? factions.b : factions.b.id;
    const seen = new Set(out.map((m) => `${m.name}\0${m.version}`));
    for (const bundled of BundledEraLockCatalog.instance.modIdentitiesForMatchup(a, b)) {
      const key = `${bundled.name}\0${bundled.version}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(bundled);
      }
    }
  }
  return out;
}

/** IPC args for a launch; empty when the server has no mods so the shell keeps its default. */
export function launchModsArgs(mods: readonly ModIdentity[] | undefined): LaunchModsArgs {
  const list = (mods ?? []).map((m) => ({ name: m.name, version: m.version }));
  return list.length > 0 ? { mods: list } : {};
}

/** True when a launch error says server mods are missing from this machine. */
export function isMissingModsError(message: string): boolean {
  return message.trim().startsWith(MISSING_MODS_PREFIX);
}

/** The mod list part of a missing-mods error, e.g. "Alpha (1), Beta (2)". */
function missingList(message: string): string {
  return message.trim().slice(MISSING_MODS_PREFIX.length).trim();
}

/**
 * The lobby launch must never strand a joiner on the lobby: a missing-mods failure still hands off to the
 * galaxy (the game just is not started) and returns a notice for the player.
 */
export function softenLobbyLaunch(launched: Result<void, string>): {
  result: Result<void, string>;
  notice: string | null;
} {
  if (launched.isOk || !isMissingModsError(launched.error)) return { result: launched, notice: null };
  return {
    result: Result.ok(undefined),
    notice: `Battlefront was not started: these mods are not installed yet (${missingList(launched.error)}). Download them from the lobby Mods list before you join a battle.`,
  };
}

/** Hard-stop message for a battle join that cannot start without the server's mods. */
export function missingModsJoinMessage(message: string): string {
  return `You cannot join this battle yet. Missing mods: ${missingList(message)}. Download them from Mods in the lobby, then try again.`;
}
