// Disk-backed catalog list: Tauri JSON file, or an in-memory fake.
import { invoke } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import { toError } from "../ports/ModLibraryPort.js";
import type { ModCatalog } from "./ModCatalogStore.js";

/** Loads and saves the catalog list. */
export abstract class CatalogPort {
  /** Reads every saved catalog. */
  abstract load(): Promise<Result<ModCatalog[], Error>>;

  /** Replaces the saved catalog list. */
  abstract save(catalogs: readonly ModCatalog[]): Promise<Result<void, Error>>;
}

/** `catalogs_load` / `catalogs_save` against app-local `mod-catalogs.json`. */
export class TauriCatalogPort extends CatalogPort {
  private static _instance: TauriCatalogPort | undefined;

  private constructor() {
    super();
  }

  /** Shared desktop catalog files. */
  static get instance(): TauriCatalogPort {
    TauriCatalogPort._instance ??= new TauriCatalogPort();
    return TauriCatalogPort._instance;
  }

  /** Reads catalogs from the shell. */
  async load(): Promise<Result<ModCatalog[], Error>> {
    try {
      return Result.ok(await invoke<ModCatalog[]>("catalogs_load"));
    } catch (error) {
      return Result.err(toError(error, "Could not read saved catalogs"));
    }
  }

  /** Writes catalogs through the shell. */
  async save(catalogs: readonly ModCatalog[]): Promise<Result<void, Error>> {
    try {
      await invoke("catalogs_save", { catalogs });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(toError(error, "Could not save catalogs"));
    }
  }
}

/** In-memory catalog list for tests and ?mock=1. */
export class FakeCatalogPort extends CatalogPort {
  catalogs: ModCatalog[] = [];

  /** Returns a copy of the in-memory list. */
  async load(): Promise<Result<ModCatalog[], Error>> {
    return Result.ok(this.catalogs.map((catalog) => ({ ...catalog, mods: [...catalog.mods] })));
  }

  /** Replaces the in-memory list. */
  async save(catalogs: readonly ModCatalog[]): Promise<Result<void, Error>> {
    this.catalogs = catalogs.map((catalog) => ({ ...catalog, mods: [...catalog.mods] }));
    return Result.ok(undefined);
  }
}
