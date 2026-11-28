// Disk-backed Nexus extras for installed mods: Tauri JSON file, or an in-memory fake.
import { invoke } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import { toError } from "../ports/ModLibraryPort.js";
import type { LibraryModMeta } from "./LibraryMetaStore.js";

/** Loads and saves the installed-mod meta list. */
export abstract class LibraryMetaPort {
  /** Reads every saved row. */
  abstract load(): Promise<Result<LibraryModMeta[], Error>>;

  /** Replaces the saved list. */
  abstract save(rows: readonly LibraryModMeta[]): Promise<Result<void, Error>>;
}

/** `library_meta_load` / `library_meta_save` against app-local `mod-library-meta.json`. */
export class TauriLibraryMetaPort extends LibraryMetaPort {
  private static _instance: TauriLibraryMetaPort | undefined;

  private constructor() {
    super();
  }

  /** Shared desktop meta file. */
  static get instance(): TauriLibraryMetaPort {
    TauriLibraryMetaPort._instance ??= new TauriLibraryMetaPort();
    return TauriLibraryMetaPort._instance;
  }

  /** Reads meta from the shell. */
  async load(): Promise<Result<LibraryModMeta[], Error>> {
    try {
      return Result.ok(await invoke<LibraryModMeta[]>("library_meta_load"));
    } catch (error) {
      return Result.err(toError(error, "Could not read mod thumbnails"));
    }
  }

  /** Writes meta through the shell. */
  async save(rows: readonly LibraryModMeta[]): Promise<Result<void, Error>> {
    try {
      await invoke("library_meta_save", { rows });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(toError(error, "Could not save mod thumbnails"));
    }
  }
}

/** In-memory meta list for tests and the browser preview. */
export class FakeLibraryMetaPort extends LibraryMetaPort {
  rows: LibraryModMeta[] = [];

  /** Returns a copy of the in-memory list. */
  async load(): Promise<Result<LibraryModMeta[], Error>> {
    return Result.ok(this.rows.map((row) => ({ ...row })));
  }

  /** Replaces the in-memory list. */
  async save(rows: readonly LibraryModMeta[]): Promise<Result<void, Error>> {
    this.rows = rows.map((row) => ({ ...row }));
    return Result.ok(undefined);
  }
}
