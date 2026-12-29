// This PC's hosted campaigns on disk, through the desktop shell: their saves, renaming and deleting them.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth/result";
import type { SaveSummary } from "../net/wire/http.js";
import { appLog, describeError } from "./AppLog.js";
import { SessionCatalog } from "./SessionCatalog.js";

/** One campaign's saves: the live game the server saves on every change, then the saves the player made. */
export type CampaignSaves = {
  autosave: { turn: number; savedAt: number };
  saves: SaveSummary[];
};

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
    return this.ask<string | null>("local_save_folder", { matchId: matchID }, null, "Could not look for the campaign's save.");
  }

  /** The campaign's autosave and saves; null when it is gone or outside the desktop app. */
  async campaignSaves(matchID: string): Promise<Result<CampaignSaves | null, string>> {
    return this.ask<CampaignSaves | null>("local_campaign_saves", { matchId: matchID }, null, "Could not read the campaign's saves.");
  }

  /** Renames one save. */
  async renameSave(matchID: string, saveId: string, name: string): Promise<Result<void, string>> {
    return this.ask<void>("local_save_rename", { matchId: matchID, saveId, name }, undefined, "Could not rename the save.");
  }

  /** Deletes one save. */
  async deleteSave(matchID: string, saveId: string): Promise<Result<void, string>> {
    return this.ask<void>("local_save_delete", { matchId: matchID, saveId }, undefined, "Could not delete the save.");
  }

  /** Renames the campaign in its autosave and in the save list, which must agree. */
  async renameCampaign(matchID: string, name: string): Promise<Result<void, string>> {
    const written = await this.ask<void>("local_campaign_rename", { matchId: matchID, name }, undefined, "Could not rename the campaign.");
    if (written.isOk) SessionCatalog.instance.rename(matchID, name);
    return written;
  }

  /** Erases the campaign with all its saves, then drops it from the save list. */
  async deleteCampaign(matchID: string): Promise<Result<void, string>> {
    const erased = await this.ask<void>("local_campaign_delete", { matchId: matchID }, undefined, "Could not delete the campaign.");
    if (erased.isOk) SessionCatalog.instance.remove(matchID);
    return erased;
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

  /** Runs one shell command; `outside` answers in a plain browser, which keeps no campaigns on disk. */
  private async ask<T>(command: string, args: Record<string, unknown>, outside: T, failure: string): Promise<Result<T, string>> {
    if (!isTauri()) return Result.ok(outside);
    try {
      return Result.ok(await invoke<T>(command, args));
    } catch (error) {
      appLog("error", "saves", `${command} failed: ${describeError(error)}`);
      return Result.err(typeof error === "string" ? error : failure);
    }
  }
}
