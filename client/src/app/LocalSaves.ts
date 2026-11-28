// Finds this PC's hosted campaign saves through the desktop shell, and clears out the ones never started.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth/result";
import { appLog, describeError } from "./AppLog.js";
import { SessionCatalog } from "./SessionCatalog.js";

/** Where the local master keeps each hosted campaign's save. */
export class LocalSaves {
  private static _instance: LocalSaves | undefined;

  private constructor() {}

  /** Shared save lookup. */
  static get instance(): LocalSaves {
    LocalSaves._instance ??= new LocalSaves();
    return LocalSaves._instance;
  }

  /** The data folder holding campaign `matchID`'s save; null when it is gone or outside the desktop app. */
  async folderOf(matchID: string): Promise<Result<string | null, string>> {
    if (!isTauri()) return Result.ok(null);
    try {
      return Result.ok(await invoke<string | null>("local_save_folder", { matchId: matchID }));
    } catch (error) {
      return Result.err(typeof error === "string" ? error : "Could not look for the campaign's save.");
    }
  }

  /** Deletes the saves of campaigns that never left their lobby, on disk and in the save list. */
  async sweepUnstarted(): Promise<void> {
    if (!isTauri()) return;
    const removed = await invoke<string[]>("local_saves_sweep").catch((error: unknown) => {
      appLog("error", "saves", `unstarted save sweep failed: ${describeError(error)}`);
      return [];
    });
    for (const id of removed) SessionCatalog.instance.remove(id);
  }
}
