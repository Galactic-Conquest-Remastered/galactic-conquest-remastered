// Port to the local mods folder: real Tauri IPC or an in-memory fake.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Result } from "true-myth";
import type { ImportOutcome, ImportProgress, LibraryMod } from "../types.js";

/** Reads the mods installed on this machine. */
export abstract class ModLibraryPort {
  /** Lists every .fbmod / .fbcollection found in the mods folder. */
  abstract list(): Promise<Result<LibraryMod[], Error>>;

  /** Absolute path of the mods folder. */
  abstract dir(): Promise<Result<string, Error>>;

  /** Deletes mod files (absolute paths) from the mods folder. */
  abstract remove(paths: readonly string[]): Promise<Result<void, Error>>;

  /**
   * Copies the mods in the picked files or folders into new subfolders of the mods folder (loose files picked together
   * share one, each archive gets its own), reporting each file's progress; one outcome per source.
   */
  abstract importFrom(sources: readonly string[], onProgress?: (progress: ImportProgress) => void): Promise<Result<ImportOutcome[], Error>>;

  /** Native folder picker; null when the user cancels. */
  abstract pickImport(): Promise<Result<string[] | null, Error>>;
}

/** Tauri commands mods_list, mods_dir, and mods_remove. */
export class TauriModLibrary extends ModLibraryPort {
  private static _instance: TauriModLibrary | undefined;

  private constructor() {
    super();
  }

  /** Shared desktop library. */
  static get instance(): TauriModLibrary {
    TauriModLibrary._instance ??= new TauriModLibrary();
    return TauriModLibrary._instance;
  }

  /** Scans the mods folder through the shell. */
  async list(): Promise<Result<LibraryMod[], Error>> {
    try {
      return Result.ok(await invoke<LibraryMod[]>("mods_list"));
    } catch (error) {
      return Result.err(toError(error, "Could not read the mods folder"));
    }
  }

  /** Asks the shell for the mods folder path. */
  async dir(): Promise<Result<string, Error>> {
    try {
      return Result.ok(await invoke<string>("mods_dir"));
    } catch (error) {
      return Result.err(toError(error, "Could not find the mods folder"));
    }
  }

  /** Deletes mod files through the shell, which refuses paths outside the mods folder. */
  async remove(paths: readonly string[]): Promise<Result<void, Error>> {
    try {
      await invoke("mods_remove", { paths });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(toError(error, "Could not delete the downloaded files"));
    }
  }

  /** Imports through the shell: .fbmod / .fbcollection files, and the mods inside .zip / .rar archives. */
  async importFrom(sources: readonly string[], onProgress?: (progress: ImportProgress) => void): Promise<Result<ImportOutcome[], Error>> {
    const unlisten = onProgress ? await listen<ImportProgress>("mods-import-progress", (event) => onProgress(event.payload)) : null;
    try {
      return Result.ok(await invoke<ImportOutcome[]>("mods_import", { sources }));
    } catch (error) {
      return Result.err(toError(error, "Could not import mods from that location"));
    } finally {
      unlisten?.();
    }
  }

  /** mods_pick_import: the picked mod files and archives, or null when cancelled. */
  async pickImport(): Promise<Result<string[] | null, Error>> {
    try {
      return Result.ok(await invoke<string[] | null>("mods_pick_import"));
    } catch (error) {
      return Result.err(toError(error, "Could not open a file picker"));
    }
  }
}

/** In-memory library for ?mock=1 and tests. */
export class FakeModLibrary extends ModLibraryPort {
  mods: LibraryMod[];
  failMessage: string | null = null;
  /** Paths passed to remove(), for tests. */
  readonly removed: string[] = [];

  constructor(mods: LibraryMod[] = []) {
    super();
    this.mods = mods;
  }

  /** Pretends a download put these mods on disk. */
  install(...added: LibraryMod[]): void {
    this.mods = [...this.mods, ...added];
  }

  /** Returns the current fake contents. */
  async list(): Promise<Result<LibraryMod[], Error>> {
    if (this.failMessage) return Result.err(new Error(this.failMessage));
    return Result.ok([...this.mods]);
  }

  /** Returns a fixed fake path. */
  async dir(): Promise<Result<string, Error>> {
    return Result.ok("C:/fake/mods");
  }

  /** Forgets the mods at these paths and records the call. */
  async remove(paths: readonly string[]): Promise<Result<void, Error>> {
    this.removed.push(...paths);
    this.mods = this.mods.filter((mod) => !paths.includes(mod.path));
    return Result.ok(undefined);
  }

  /** Pretends to import one sample mod per source, named after it; blank sources fail. */
  async importFrom(sources: readonly string[]): Promise<Result<ImportOutcome[], Error>> {
    return Result.ok(sources.map((source) => this.importOne(source)));
  }

  // One fake import outcome for a source.
  private importOne(source: string): ImportOutcome {
    const leaf = source.trim().split(/[\\/]/).filter(Boolean).pop();
    if (!leaf) return { file: source, error: "Enter a file or folder path." };
    const mod: LibraryMod = {
      name: leaf.replace(/\.(fbmod|fbcollection)$/i, ""),
      version: "1.0",
      category: "Gameplay",
      scope: "server",
      fileSize: 5 * 1024 * 1024,
      path: `C:/fake/mods/${leaf}.fbmod`,
    };
    this.install(mod);
    return { file: leaf, mods: [mod] };
  }

  /** Mock picker; tests set `pickedImport` to paths. */
  pickedImport: string[] | null = null;

  /** Returns the scripted folder, or null (cancel). */
  async pickImport(): Promise<Result<string[] | null, Error>> {
    return Result.ok(this.pickedImport);
  }
}

/** Normalizes an invoke rejection (string, Error, or other) into an Error. */
export function toError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string" && error.length > 0) return new Error(error);
  return new Error(fallback);
}
