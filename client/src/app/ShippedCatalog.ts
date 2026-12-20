// Loads shipped galaxy/faction JSON and user-imported galaxies for pre-start lobby drafts.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { FactionDefinitionStructuralSchema } from "@shared/faction/schema.js";
import type { FactionItemCategory } from "@shared/faction/sharedRules.js";
import {
  GalaxySchemaFactory,
  galaxySupportsCapitals,
  type NormalizedGalaxyDefinition,
} from "@shared/galaxy/schema.js";
import { BundledEraLockCatalog } from "@shared/mods/bundledEraLocks.js";
import { asUserCopy, isBuiltInCopyId } from "./galaxyCopies.js";

export type ShippedGalaxyOption = {
  id: string;
  name: string;
  planetCount: number;
  supportsCapitals: boolean;
  source: string;
  definition: NormalizedGalaxyDefinition;
};

export type ShippedFactionOption = {
  id: string;
  name: string;
  itemCount: number;
};

export type ShippedFactionItem = {
  id: string;
  name: string;
  category: FactionItemCategory;
  /** Set on items a campaign sells only when it runs that mod. */
  requires?: "battlefront-plus";
};

export type ShippedFactionSide = {
  id: string;
  name: string;
};

export type ClassicMatchupPreset = {
  id: string;
  name: string;
  description: string;
  /** True for a same-era pair, the only kind native maps can play. */
  sameEra: boolean;
  factions: {
    a: ShippedFactionSide;
    b: ShippedFactionSide;
  };
};

/** The supported matchups (user-locked 2026-11-25): the three eras, then the cross-era EraLock pairs. Names use short
 * faction names so the settings stepper stays on one line. */
const CLASSIC_PRESET_DEFINITIONS: ReadonlyArray<{
  id: string;
  name: string;
  description: string;
  sameEra: boolean;
  a: string;
  b: string;
}> = [
  { id: "galactic-civil-war", name: "Rebels vs Empire", description: "Original trilogy", sameEra: true, a: "rebel-alliance", b: "galactic-empire" },
  { id: "clone-wars", name: "Republic vs Separatists", description: "Prequel era", sameEra: true, a: "galactic-republic", b: "separatist-alliance" },
  { id: "first-order-war", name: "Resistance vs First Order", description: "Sequel era", sameEra: true, a: "resistance", b: "first-order" },
  { id: "empire-cis", name: "Empire vs Separatists", description: "Cross-era (EraLock)", sameEra: false, a: "separatist-alliance", b: "galactic-empire" },
  { id: "republic-empire", name: "Republic vs Empire", description: "Cross-era (EraLock)", sameEra: false, a: "galactic-republic", b: "galactic-empire" },
  { id: "republic-first-order", name: "Republic vs First Order", description: "Cross-era (EraLock)", sameEra: false, a: "galactic-republic", b: "first-order" },
];

const galaxyModules = import.meta.glob(
  "@content/galaxies/*.galaxy.json",
  { eager: true, import: "default" },
);

const factionModules = import.meta.glob(
  "@content/factions/*.faction.json",
  { eager: true, import: "default" },
);

const USER_GALAXIES_KEY = "gc.userGalaxies.v1";

/** Parses shipped JSON catalogs and user-imported galaxies for campaign settings UI. */
export class ShippedCatalog {
  private static _instance: ShippedCatalog | undefined;
  private galaxies: ShippedGalaxyOption[];
  private readonly shippedGalaxyIds: Set<string>;
  /** Built-in galaxies by id; saved galaxies never take these ids (see `asUserCopy`). */
  private readonly shippedOriginals: Map<string, ShippedGalaxyOption>;
  private readonly builtInDefs: Map<string, NormalizedGalaxyDefinition>;
  private readonly factions: ShippedFactionOption[];
  private readonly presets: ClassicMatchupPreset[];
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private userLoaded = false;

  private constructor(
    galaxies: ShippedGalaxyOption[],
    factions: ShippedFactionOption[],
    presets: ClassicMatchupPreset[],
  ) {
    this.shippedGalaxyIds = new Set(galaxies.map((g) => g.id));
    this.shippedOriginals = new Map(galaxies.map((g) => [g.id, g]));
    this.builtInDefs = new Map(galaxies.map((g) => [g.id, g.definition]));
    this.galaxies = galaxies;
    this.factions = factions;
    this.presets = presets;
    this.loadStoredUserGalaxies();
  }

  /** Subscribes to catalog updates (user galaxy imports). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Monotonic snapshot version for React external-store reads. */
  getVersion(): number {
    return this.version;
  }

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  private toOption(
    def: NormalizedGalaxyDefinition,
    source: "shipped" | "user",
  ): ShippedGalaxyOption {
    return {
      id: def.id,
      name: def.name,
      planetCount: def.planets.length,
      supportsCapitals: galaxySupportsCapitals(def),
      source,
      definition: def,
    };
  }

  private mergeUserGalaxy(def: NormalizedGalaxyDefinition): ShippedGalaxyOption {
    const option = this.toOption(def, "user");
    const next = this.galaxies.filter((g) => g.id !== def.id);
    next.push(option);
    this.galaxies = next.sort((a, b) => a.name.localeCompare(b.name));
    return option;
  }

  /** Saved user galaxies, for the copy rule. */
  private userDefs(): NormalizedGalaxyDefinition[] {
    return this.galaxies.filter((g) => g.source === "user").map((g) => g.definition);
  }

  private loadStoredUserGalaxies(): void {
    try {
      const raw = globalThis.localStorage?.getItem(USER_GALAXIES_KEY);
      if (!raw) return;
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list)) return;
      let migrated = false;
      for (const item of list) {
        const parsed = GalaxySchemaFactory.safeParseFile(item);
        if (!parsed.success) continue;
        // An old save under a built-in id becomes a custom galaxy, or is dropped when it equals the built-in.
        // In the desktop app the disk folder is the real store and migrates its own copy, so a cached one is dropped.
        const builtInId = this.shippedGalaxyIds.has(parsed.data.id);
        const copy = builtInId && isTauri() ? null : asUserCopy(parsed.data, this.builtInDefs, this.userDefs());
        if (copy !== parsed.data) migrated = true;
        if (copy) this.mergeUserGalaxy(copy);
      }
      if (migrated) this.persistStoredUserGalaxies();
    } catch {
      // Ignore corrupt local cache.
    }
  }

  private persistStoredUserGalaxies(): void {
    try {
      const userDefs = this.galaxies
        .filter((g) => g.source === "user")
        .map((g) => g.definition);
      globalThis.localStorage?.setItem(USER_GALAXIES_KEY, JSON.stringify(userDefs));
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }

  /** Loads user-imported galaxies saved in Tauri's app-local galaxies folder. */
  async ensureUserGalaxiesLoaded(): Promise<void> {
    if (this.userLoaded || !isTauri()) return;
    this.userLoaded = true;
    try {
      const rawList = await invoke<string[]>("user_galaxies_list");
      let changed = false;
      let migrated = false;
      for (const rawText of rawList) {
        try {
          const parsed = GalaxySchemaFactory.safeParseFile(JSON.parse(rawText));
          if (!parsed.success) continue;
          const copy = asUserCopy(parsed.data, this.builtInDefs, this.userDefs());
          if (copy !== parsed.data) {
            // An old file under a built-in id moves to its custom id, or goes when it equals the built-in.
            migrated = true;
            if (copy) await invoke("user_galaxies_save", { id: copy.id, json: JSON.stringify(copy, null, 2) });
            await invoke("user_galaxies_delete", { id: parsed.data.id });
          }
          if (copy) this.mergeUserGalaxy(copy);
          changed = true;
        } catch {
          // Skip invalid files.
        }
      }
      if (migrated) this.persistStoredUserGalaxies();
      if (changed) this.emit();
    } catch {
      // Ignore Tauri bridge failures outside desktop shell.
    }
  }

  /** Validates and imports one user `.galaxy.json` string, persisting it locally. */
  async importGalaxyJson(
    rawText: string,
  ): Promise<{ ok: true; galaxy: ShippedGalaxyOption } | { ok: false; error: string }> {
    let raw: unknown;
    try {
      raw = JSON.parse(rawText);
    } catch {
      return { ok: false, error: "Galaxy file is not valid JSON." };
    }
    const parsed = GalaxySchemaFactory.safeParseFile(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const where = first && first.path.length > 0 ? `${first.path.join(".")}: ` : "";
      return {
        ok: false,
        error: `${where}${first?.message ?? "Invalid galaxy definition."}`,
      };
    }
    // A built-in is never overridden: its edit is stored as a custom galaxy (or not at all when unchanged).
    const copy = asUserCopy(parsed.data, this.builtInDefs, this.userDefs());
    if (!copy) return { ok: true, galaxy: this.shippedOriginals.get(parsed.data.id)! };
    const option = this.mergeUserGalaxy(copy);
    this.persistStoredUserGalaxies();
    if (isTauri()) {
      try {
        await invoke("user_galaxies_save", {
          id: copy.id,
          json: JSON.stringify(copy, null, 2),
        });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    this.emit();
    return { ok: true, galaxy: option };
  }

  /** Saved galaxies that are custom copies of a built-in (`<id>-custom`), which shadow nothing but go stale when the built-in changes. */
  listBuiltInCopies(): readonly ShippedGalaxyOption[] {
    return this.galaxies.filter((g) => g.source === "user" && isBuiltInCopyId(g.id, this.shippedGalaxyIds));
  }

  /** Deletes every saved copy of a built-in (storage and disk) so only the shipped versions remain; returns how many went. */
  async removeBuiltInCopies(): Promise<number> {
    let removed = 0;
    for (const copy of this.listBuiltInCopies()) {
      if (await this.deleteUserGalaxy(copy.id)) removed += 1;
    }
    return removed;
  }

  /** True when `id` belongs to a built-in shipped galaxy. */
  isShippedGalaxy(id: string): boolean {
    return this.shippedGalaxyIds.has(id);
  }

  /** Removes a user-saved galaxy from storage and disk; built-ins cannot be removed. */
  async deleteUserGalaxy(id: string): Promise<boolean> {
    if (this.shippedGalaxyIds.has(id)) return false;
    const before = this.galaxies.length;
    this.galaxies = this.galaxies.filter((g) => g.id !== id);
    if (this.galaxies.length === before) return false;
    this.persistStoredUserGalaxies();
    if (isTauri()) {
      try {
        await invoke("user_galaxies_delete", { id });
      } catch {
        // Ignore missing file on disk.
      }
    }
    this.emit();
    return true;
  }

  /** Shared shipped catalog loader. */
  static get instance(): ShippedCatalog {
    ShippedCatalog._instance ??= ShippedCatalog.create();
    return ShippedCatalog._instance;
  }

  /** Galaxy pickers for the host draft phase. */
  listGalaxies(): readonly ShippedGalaxyOption[] {
    return this.galaxies;
  }

  /** One shipped galaxy by id. */
  findGalaxy(id: string): ShippedGalaxyOption | undefined {
    return this.galaxies.find((g) => g.id === id);
  }

  /** Faction metadata for side pickers and labels. */
  listFactions(): readonly ShippedFactionOption[] {
    return this.factions;
  }

  /** One shipped faction by id. */
  findFaction(id: string): ShippedFactionOption | undefined {
    return this.factions.find((f) => f.id === id);
  }

  /** Display name for a faction id (falling back to the slug). */
  factionName(id: string): string {
    return this.findFaction(id)?.name ?? id;
  }

  /** Classic two-faction quick-pick presets (UI convenience only; state stores `{ a, b }`). */
  listMatchupPresets(): readonly ClassicMatchupPreset[] {
    return this.presets;
  }

  /** Finds a classic preset matching `(a, b)` regardless of side ordering, or undefined for custom matchups. */
  findPresetForPair(a: string, b: string): ClassicMatchupPreset | undefined {
    return this.presets.find(
      (preset) =>
        (preset.factions.a.id === a && preset.factions.b.id === b) ||
        (preset.factions.a.id === b && preset.factions.b.id === a),
    );
  }

  /** Human-readable matchup summary for menus/cards. */
  formatMatchupLabel(a: string, b: string): string {
    return `${this.factionName(a)} vs ${this.factionName(b)}`;
  }

  /**
   * Returns compatibility errors if the matchup has no shipped EraLock, or if `galaxyId` has planets/orbits
   * unsupported by it. CO-OP modes count as playable only when `singleplayer`, matching the server; `nativeMaps`
   * uses no EraLock.
   */
  validateMatchupCoverage(galaxyId: string, a: string, b: string, singleplayer = false, nativeMaps = false): string[] {
    if (!BundledEraLockCatalog.instance.findForMatchup(a, b)) {
      return [`${this.formatMatchupLabel(a, b)} has no supported EraLock`];
    }
    const galaxy = this.findGalaxy(galaxyId);
    if (!galaxy) return [];
    return BundledEraLockCatalog.instance.validateGalaxyMatchup(
      galaxy.definition,
      a,
      b,
      singleplayer,
      nativeMaps,
    );
  }

  /** Shop items of one shipped faction, for per-item gameplay settings. */
  /** A faction's items; with `mods`, only those a campaign running that mod list sells (Battlefront+ items need
   * Battlefront+ in it), as the server's catalog does. */
  factionItems(factionId: string, mods?: { battlefrontPlus: boolean }): readonly ShippedFactionItem[] {
    for (const [path, raw] of Object.entries(factionModules)) {
      if (!path.endsWith(".faction.json")) continue;
      const parsed = FactionDefinitionStructuralSchema.safeParse(raw);
      if (!parsed.success || parsed.data.id !== factionId) continue;
      return parsed.data.items
        .filter((item) => !mods || !item.requires || mods.battlefrontPlus)
        .map((item) => ({
          id: item.id,
          name: item.name,
          category: item.category,
          ...(item.requires ? { requires: item.requires } : {}),
        }));
    }
    return [];
  }

  /** Builds the singleton with factions loaded before preset binding. */
  private static create(): ShippedCatalog {
    const factions = ShippedCatalog.loadFactions();
    const knownFactionIds = new Set(factions.map((f) => f.id));
    const factionNamesById = new Map(factions.map((f) => [f.id, f.name]));
    const galaxies = ShippedCatalog.loadGalaxies();
    // Only matchups with a shipped EraLock are pickable.
    const presets: ClassicMatchupPreset[] = CLASSIC_PRESET_DEFINITIONS
      .filter((p) => knownFactionIds.has(p.a) && knownFactionIds.has(p.b))
      .filter((p) => BundledEraLockCatalog.instance.findForMatchup(p.a, p.b) !== undefined)
      .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        sameEra: p.sameEra,
        factions: {
          a: { id: p.a, name: factionNamesById.get(p.a) ?? p.a },
          b: { id: p.b, name: factionNamesById.get(p.b) ?? p.b },
        },
      }));
    return new ShippedCatalog(galaxies, factions, presets);
  }

  /** Validates and maps eager galaxy glob entries. */
  private static loadGalaxies(): ShippedGalaxyOption[] {
    const out: ShippedGalaxyOption[] = [];
    for (const [path, raw] of Object.entries(galaxyModules)) {
      if (!path.endsWith(".galaxy.json")) continue;
      const parsed = GalaxySchemaFactory.safeParseFile(raw);
      if (!parsed.success) continue;
      out.push({
        id: parsed.data.id,
        name: parsed.data.name,
        planetCount: parsed.data.planets.length,
        supportsCapitals: galaxySupportsCapitals(parsed.data),
        source: "shipped",
        definition: parsed.data,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Validates and maps eager faction glob entries. */
  private static loadFactions(): ShippedFactionOption[] {
    const out: ShippedFactionOption[] = [];
    for (const [path, raw] of Object.entries(factionModules)) {
      if (!path.endsWith(".faction.json")) continue;
      const parsed = FactionDefinitionStructuralSchema.safeParse(raw);
      if (!parsed.success) continue;
      out.push({
        id: parsed.data.id,
        name: parsed.data.name,
        itemCount: parsed.data.items.length,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
}
