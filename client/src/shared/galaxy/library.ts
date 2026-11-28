// Loads galaxy JSON libraries. Battle map and mode ids are not validated.
import { Logger } from "../util/log.js";
import { GalaxyFileSource, joinGalaxyPath } from "./galaxyFileSource.js";
import {
  galaxySupportsCapitals,
  GalaxySchemaFactory,
  type NormalizedGalaxyDefinition,
} from "./schema.js";

export type GalaxySourceKind = "builtin" | "user";

export type GalaxySummary = {
  id: string;
  name: string;
  planetCount: number;
  supportsCapitals: boolean;
  source: GalaxySourceKind;
};

export type LoadIssue = {
  path: string;
  message: string;
};

export type LoadError = {
  file: string;
  issues: LoadIssue[];
};

type LoadedGalaxy = {
  definition: NormalizedGalaxyDefinition;
  source: GalaxySourceKind;
};

/** Indexes validated galaxy definitions from built-in and user directories. */
export class GalaxyLibrary {
  private readonly galaxies = new Map<string, LoadedGalaxy>();

  private constructor(readonly errors: LoadError[]) {}

  /** Loads galaxy files from configured directories. */
  static async create(options: {
    builtInDir: string;
    userDir?: string;
    source: GalaxyFileSource;
  }): Promise<GalaxyLibrary> {
    const source = options.source;
    const errors: LoadError[] = [];
    const library = new GalaxyLibrary(errors);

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

  /** Lists loaded galaxies sorted by id. */
  list(): GalaxySummary[] {
    return [...this.galaxies.entries()]
      .map(([id, entry]) => ({
        id,
        name: entry.definition.name,
        planetCount: entry.definition.planets.length,
        supportsCapitals: galaxySupportsCapitals(entry.definition),
        source: entry.source,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Returns a loaded galaxy definition by id. */
  get(id: string): NormalizedGalaxyDefinition | undefined {
    return this.galaxies.get(id)?.definition;
  }

  /** True when a galaxy id loaded successfully. */
  has(id: string): boolean {
    return this.galaxies.has(id);
  }

  /** Loads every *.galaxy.json file in a directory. */
  private async loadDirectory(options: {
    dir: string;
    source: GalaxyFileSource;
    sourceKind: GalaxySourceKind;
    errors: LoadError[];
    throwOnError: boolean;
  }): Promise<void> {
    let names: string[] = [];
    try {
      names = await options.source.listFileNames(options.dir);
    } catch (err) {
      if (options.sourceKind === "user") {
        Logger.instance.warn(
          `Galaxy user directory not readable (${options.dir}): ${String(err)}`,
        );
        return;
      }
      throw err;
    }

    for (const name of names) {
      if (!name.endsWith(".galaxy.json")) {
        continue;
      }
      const fileStem = name.slice(0, -".galaxy.json".length);
      const filePath = joinGalaxyPath(options.dir, name);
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
        Logger.instance.warn(`Skipping invalid user galaxy ${filePath}: ${message}`);
        continue;
      }

      const parsed = GalaxySchemaFactory.safeParseFile(raw, fileStem);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          path: issue.path.length > 0 ? issue.path.join(".") : "(root)",
          message: issue.message,
        }));
        const loadError: LoadError = { file: filePath, issues };
        if (options.throwOnError) {
          const detail = issues.map((i) => `${i.path}: ${i.message}`).join("; ");
          throw new Error(`Invalid built-in galaxy ${filePath}: ${detail}`);
        }
        options.errors.push(loadError);
        Logger.instance.warn(
          `Skipping invalid user galaxy ${filePath}: ${issues.map((i) => i.message).join("; ")}`,
        );
        continue;
      }

      const definition = parsed.data;

      // A user galaxy with a built-in id is the map editor's saved edit of that built-in, so it replaces it.
      if (options.sourceKind === "user" && this.galaxies.get(definition.id)?.source === "builtin") {
        Logger.instance.info(`User galaxy ${filePath} replaces built-in "${definition.id}"`);
      }

      this.galaxies.set(definition.id, {
        definition,
        source: options.sourceKind,
      });
    }
  }
}
