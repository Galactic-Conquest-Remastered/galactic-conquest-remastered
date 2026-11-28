// Loads faction JSON libraries and shipped shop rules with validation.
import { Logger } from "../util/log.js";
import { FactionFileSource, joinFactionPath } from "./factionFileSource.js";
import {
  FactionSchemaFactory,
  ShopRulesSchema,
  type NormalizedFactionDefinition,
  type ShopRules,
} from "./schema.js";

export type FactionSourceKind = "builtin" | "user";

export type FactionSummary = {
  id: string;
  name: string;
  itemCount: number;
  source: FactionSourceKind;
};

export type LoadIssue = {
  path: string;
  message: string;
};

export type LoadError = {
  file: string;
  issues: LoadIssue[];
};

type LoadedFaction = {
  definition: NormalizedFactionDefinition;
  source: FactionSourceKind;
};

const SHOP_RULES_FILE = "shop-rules.json";

/** Indexes validated faction definitions from built-in and user directories. */
export class FactionLibrary {
  private readonly factions = new Map<string, LoadedFaction>();

  private constructor(
    readonly shopRules: ShopRules,
    readonly errors: LoadError[],
  ) {}

  /** Loads shop rules and faction files from configured directories. */
  static async create(options: {
    builtInDir: string;
    userDir?: string;
    source: FactionFileSource;
  }): Promise<FactionLibrary> {
    const source = options.source;
    const shopRules = await FactionLibrary.loadShopRules(
      options.builtInDir,
      source,
    );
    const errors: LoadError[] = [];
    const library = new FactionLibrary(shopRules, errors);

    await library.loadDirectory({
      dir: options.builtInDir,
      source,
      sourceKind: "builtin",
      errors,
      throwOnError: true,
    });

    if (options.userDir !== undefined) {
      await library.loadDirectory({
        dir: options.userDir,
        source,
        sourceKind: "user",
        errors,
        throwOnError: false,
      });
    }

    return library;
  }

  /** Lists loaded factions sorted by id. */
  list(): FactionSummary[] {
    return [...this.factions.entries()]
      .map(([id, entry]) => ({
        id,
        name: entry.definition.name,
        itemCount: entry.definition.items.length,
        source: entry.source,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Returns a loaded faction definition by id. */
  get(id: string): NormalizedFactionDefinition | undefined {
    return this.factions.get(id)?.definition;
  }

  /** True when a faction id loaded successfully. */
  has(id: string): boolean {
    return this.factions.has(id);
  }

  /** Loads and validates the shipped shop-rules.json from the built-in dir. */
  private static async loadShopRules(
    builtInDir: string,
    source: FactionFileSource,
  ): Promise<ShopRules> {
    const filePath = joinFactionPath(builtInDir, SHOP_RULES_FILE);
    let raw: unknown;
    try {
      const text = await source.readText(filePath);
      raw = JSON.parse(text) as unknown;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid built-in shop rules ${filePath}: ${message}`);
    }

    const parsed = ShopRulesSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) =>
          i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
        )
        .join("; ");
      throw new Error(`Invalid built-in shop rules ${filePath}: ${detail}`);
    }
    return parsed.data;
  }

  /** Loads every *.faction.json file in a directory. */
  private async loadDirectory(options: {
    dir: string;
    source: FactionFileSource;
    sourceKind: FactionSourceKind;
    errors: LoadError[];
    throwOnError: boolean;
  }): Promise<void> {
    let names: string[] = [];
    try {
      names = await options.source.listFileNames(options.dir);
    } catch (err) {
      if (options.sourceKind === "user") {
        Logger.instance.warn(
          `Faction user directory not readable (${options.dir}): ${String(err)}`,
        );
        return;
      }
      throw err;
    }

    for (const name of names) {
      if (!name.endsWith(".faction.json")) {
        continue;
      }
      const fileStem = name.slice(0, -".faction.json".length);
      const filePath = joinFactionPath(options.dir, name);
      let raw: unknown;
      try {
        const text = await options.source.readText(filePath);
        raw = JSON.parse(text) as unknown;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const loadError: LoadError = {
          file: filePath,
          issues: [{ path: "(file)", message }],
        };
        if (options.throwOnError) {
          throw new Error(`${filePath}: ${message}`);
        }
        options.errors.push(loadError);
        Logger.instance.warn(`Skipping invalid user faction ${filePath}: ${message}`);
        continue;
      }

      const parsed = FactionSchemaFactory.safeParseFile(raw, fileStem);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          path: issue.path.length > 0 ? issue.path.join(".") : "(root)",
          message: issue.message,
        }));
        const loadError: LoadError = { file: filePath, issues };
        if (options.throwOnError) {
          const detail = issues.map((i) => `${i.path}: ${i.message}`).join("; ");
          throw new Error(`Invalid built-in faction ${filePath}: ${detail}`);
        }
        options.errors.push(loadError);
        Logger.instance.warn(
          `Skipping invalid user faction ${filePath}: ${issues.map((i) => i.message).join("; ")}`,
        );
        continue;
      }

      const definition = parsed.data;

      if (options.sourceKind === "user" && this.factions.has(definition.id)) {
        const loadError: LoadError = {
          file: filePath,
          issues: [
            {
              path: "id",
              message: `User faction id "${definition.id}" collides with a built-in faction`,
            },
          ],
        };
        options.errors.push(loadError);
        Logger.instance.warn(
          `Skipping user faction ${filePath}: id collides with built-in "${definition.id}"`,
        );
        continue;
      }

      this.factions.set(definition.id, {
        definition,
        source: options.sourceKind,
      });
    }
  }
}
