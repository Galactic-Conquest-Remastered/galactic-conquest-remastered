// Manifest of shipped EraLock mods, faction-pair matching, and galaxy coverage validation; every mod runs on IOI.
import { z } from "zod";
import { MapCatalog } from "../galaxy/mapCatalog.js";
import { ModeRoller } from "../galaxy/modeRoller.js";
import type {
  FixedBattleLink,
  NormalizedBattleLink,
  NormalizedGalaxyDefinition,
  WeightedBattleOption,
} from "../galaxy/schema.js";
import manifestJson from "./eralock-manifest.json" with { type: "json" };
import { IoiSupport } from "./ioiSupport.js";
import { UnsupportedCellInputSchema, cellKey } from "./unsupportedCells.js";

export type BundledModIdentity = {
  name: string;
  version: string;
};

const EraLockModEntrySchema = z
  .object({
    id: z.string().min(1),
    file: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1),
    factions: z.tuple([z.string().min(1), z.string().min(1)]),
    // False parks the row: campaigns cannot pick its matchup and builds leave its file out.
    shipped: z.boolean(),
    unsupported: z.array(UnsupportedCellInputSchema),
  })
  .strict()
  .superRefine((entry, ctx) => {
    if (entry.factions[0] === entry.factions[1]) {
      ctx.addIssue({
        code: "custom",
        message: `EraLock mod "${entry.id}" factions must be distinct`,
        path: ["factions"],
      });
    }
  });

const EraLockManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    mods: z.array(EraLockModEntrySchema),
  })
  .strict();

export type BundledEraLockUnsupportedCell = {
  map: string;
  mode: string;
  mapName: string;
  modeName: string;
  reason?: string;
};

export type BundledEraLockMod = {
  id: string;
  file: string;
  name: string;
  version: string;
  factions: readonly [string, string];
  unsupported: readonly BundledEraLockUnsupportedCell[];
};

/** Canonical unordered pair key so (a, b) and (b, a) resolve identically. */
function pairKey(a: string, b: string): string {
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

/** Browser- and Node-safe catalog of shipped EraLock mods and map/mode support rules. */
export class BundledEraLockCatalog {
  private static _instance: BundledEraLockCatalog | undefined;
  private readonly mods: readonly BundledEraLockMod[];
  private readonly byPair = new Map<string, BundledEraLockMod>();
  private readonly byIdentity = new Set<string>();
  private readonly unsupportedByModId = new Map<string, Set<string>>();

  private constructor(mods: readonly BundledEraLockMod[]) {
    this.mods = mods;
    for (const mod of mods) {
      this.byPair.set(pairKey(mod.factions[0], mod.factions[1]), mod);
      this.byIdentity.add(`${mod.name}\0${mod.version}`);
      // Every mod runs on IOI, so it also cannot run anything IOI cannot.
      const set = new Set<string>(IoiSupport.instance.cellKeys);
      for (const cell of mod.unsupported) {
        set.add(cellKey(cell.map, cell.mode));
      }
      this.unsupportedByModId.set(mod.id, set);
    }
  }

  /** Shared validated EraLock catalog parsed from eralock-manifest.json. */
  static get instance(): BundledEraLockCatalog {
    if (!BundledEraLockCatalog._instance) {
      BundledEraLockCatalog._instance = BundledEraLockCatalog.fromManifest(manifestJson);
    }
    return BundledEraLockCatalog._instance;
  }

  /** Parses a manifest with the strict Zod schema; only rows marked `shipped` load, parked rows are checked and dropped. */
  static fromManifest(raw: unknown): BundledEraLockCatalog {
    const parsed = EraLockManifestSchema.parse(raw);
    return new BundledEraLockCatalog(parsed.mods.filter((mod) => mod.shipped));
  }

  /** Lists all shipped EraLock entries. */
  list(): readonly BundledEraLockMod[] {
    return this.mods;
  }

  /** Finds the bundled EraLock mod active for an unordered faction pair, if any. */
  findForMatchup(factionA: string, factionB: string): BundledEraLockMod | undefined {
    return this.byPair.get(pairKey(factionA, factionB));
  }

  /** Returns mod identities needed by kyber/join for a matchup (empty when none apply). */
  modIdentitiesForMatchup(
    factionA: string,
    factionB: string,
  ): BundledModIdentity[] {
    const match = this.findForMatchup(factionA, factionB);
    return match ? [{ name: match.name, version: match.version }] : [];
  }

  /** True when `(name, version)` names one of the bundled EraLock mods. */
  isBundledIdentity(mod: { name: string; version: string }): boolean {
    return this.byIdentity.has(`${mod.name}\0${mod.version}`);
  }

  /** True when the given Kyber `(map, mode)` is supported under `mod` (or when no EraLock is active). */
  isSupported(
    mod: BundledEraLockMod | undefined,
    kyberMapId: string,
    kyberModeId: string,
  ): boolean {
    if (!mod) return true;
    const set = this.unsupportedByModId.get(mod.id);
    if (!set) return true;
    return !set.has(cellKey(kyberMapId, kyberModeId));
  }

  /**
   * True when `(map, mode)` may be rolled: supported under `mod`, and not a CO-OP mode unless the
   * campaign is singleplayer. Multiplayer never rolls CO-OP, whatever the galaxy file says.
   */
  isPlayable(
    mod: BundledEraLockMod | undefined,
    kyberMapId: string,
    kyberModeId: string,
    singleplayer: boolean,
  ): boolean {
    if (!singleplayer && MapCatalog.instance.isSinglePlayerOnly(kyberModeId)) return false;
    return this.isSupported(mod, kyberMapId, kyberModeId);
  }

  /**
   * Picks a playable battle `(map, mode)` for a link, falling back to planet then galaxy fallback.
   * `singleplayer` defaults to false so a caller that forgets the flag can never roll CO-OP.
   */
  resolveSupportedLink(
    link: NormalizedBattleLink,
    planetFallback: FixedBattleLink | undefined,
    galaxyFallback: FixedBattleLink | undefined,
    mod: BundledEraLockMod | undefined,
    random: { Number(): number },
    singleplayer = false,
  ): FixedBattleLink {
    const primary: WeightedBattleOption[] =
      link.kind === "fixed"
        ? [{ ...link, weight: 1 }]
        : [...link.options];
    const supported = primary.filter((opt) =>
      this.isPlayable(mod, opt.map, opt.mode, singleplayer),
    );
    if (supported.length > 0) {
      const chosen = ModeRoller.instance.resolveOptions(supported, random);
      return {
        kind: "fixed",
        map: chosen.map,
        mode: chosen.mode,
        mapName: chosen.mapName,
        modeName: chosen.modeName,
      };
    }
    if (
      planetFallback &&
      this.isPlayable(mod, planetFallback.map, planetFallback.mode, singleplayer)
    ) {
      return planetFallback;
    }
    if (
      galaxyFallback &&
      this.isPlayable(mod, galaxyFallback.map, galaxyFallback.mode, singleplayer)
    ) {
      return galaxyFallback;
    }
    const label =
      primary[0] !== undefined
        ? `${primary[0].mapName} (${primary[0].modeName})`
        : "unknown map";
    throw new Error(
      mod
        ? `No map/mode or fallback supported by ${mod.name} (primary: ${label})`
        : `No valid map/mode option available for ${label}`,
    );
  }

  /**
   * Validates that every battle-capable planet (and spaceBattle) in `galaxy` has at least
   * one playable primary option, planet fallback, or galaxy fallback for `(factionA, factionB)`.
   * Playable excludes CO-OP modes unless `singleplayer` is true, so a multiplayer campaign is
   * rejected when a world could only ever roll CO-OP. `nativeMaps` loads no EraLock (the server moves every
   * battle onto the era's worlds at the start), so only the CO-OP rule applies.
   */
  validateGalaxyMatchup(
    galaxy: NormalizedGalaxyDefinition,
    factionA: string,
    factionB: string,
    singleplayer = false,
    nativeMaps = false,
  ): string[] {
    const mod = nativeMaps ? undefined : this.findForMatchup(factionA, factionB);
    if (!mod && singleplayer) return [];

    const errors: string[] = [];
    const galaxyFallbackOk =
      galaxy.fallbackBattle !== undefined &&
      this.isPlayable(mod, galaxy.fallbackBattle.map, galaxy.fallbackBattle.mode, singleplayer);

    const checkLink = (
      label: string,
      link: NormalizedBattleLink,
      planetFallback?: FixedBattleLink,
    ) => {
      const options =
        link.kind === "fixed" ? [link] : link.options;
      const anyPrimaryOk = options.some((opt) =>
        this.isPlayable(mod, opt.map, opt.mode, singleplayer),
      );
      if (anyPrimaryOk) return;
      const planetFallbackOk =
        planetFallback !== undefined &&
        this.isPlayable(mod, planetFallback.map, planetFallback.mode, singleplayer);
      if (planetFallbackOk || galaxyFallbackOk) return;

      const summary = options
        .map((opt) => `${opt.mapName} / ${opt.modeName}`)
        .join(", ");
      const coopOnly =
        !singleplayer &&
        options.some(
          (opt) =>
            this.isSupported(mod, opt.map, opt.mode) &&
            MapCatalog.instance.isSinglePlayerOnly(opt.mode),
        );
      errors.push(
        coopOnly
          ? `${label} (${summary}) only offers singleplayer-only CO-OP modes and has no multiplayer fallback`
          : `${label} (${summary}) is unsupported by ${mod?.name ?? "the active mods"} and has no supported fallback`,
      );
    };

    for (const planet of galaxy.planets) {
      if (!planet.battle) continue;
      checkLink(`Planet "${planet.name}"`, planet.battle, planet.fallbackBattle);
    }
    checkLink("Orbit battle", galaxy.spaceBattle);
    return errors;
  }
}
