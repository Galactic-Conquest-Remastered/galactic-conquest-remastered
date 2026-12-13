// Converts CampaignSettings values to BF II menu labels and validates patches.
import {
  BOT_DIFFICULTIES,
  CampaignSettingsSchema,
  COMEBACK_LOSSES_MAX,
  type BotDifficulty,
  type CampaignSettings,
  type WinCondition,
} from "@shared/game/settings.js";
import { mergeGameplay } from "@shared/gameplay/schema.js";
import type { z } from "zod";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";

export type SettingsFieldErrors = Partial<
  Record<
    | keyof CampaignSettings
    | "matchup"
    | "elections"
    | "maxShips"
    | "turnSeconds"
    | "startingCredits"
    | "rewardScalePercent",
    string
  >
>;

/** Maps server campaign settings enums to on-screen copy. */
export class SettingsViewMapper {
  private static _instance: SettingsViewMapper | undefined;

  private readonly winLabels: Record<WinCondition, string> = {
    "all-planets": "Capture all planets",
    capital: "Capture enemy capital",
  };

  private readonly botDifficultyLabels: Record<BotDifficulty, string> = {
    padawan: "Padawan",
    knight: "Knight",
    master: "Master",
  };

  private constructor() {}

  /** Shared settings label mapper. */
  static get instance(): SettingsViewMapper {
    SettingsViewMapper._instance ??= new SettingsViewMapper();
    return SettingsViewMapper._instance;
  }

  /** Display name for a faction slug from the shipped catalog. */
  factionLabel(factionId: string): string {
    return ShippedCatalog.instance.factionName(factionId);
  }

  /** Matchup preset display name, or the plain pair for an older saved matchup that is no preset. */
  matchupPresetLabel(factions: CampaignSettings["factions"]): string {
    return ShippedCatalog.instance.findPresetForPair(factions.a, factions.b)?.name ?? this.matchupPairLabel(factions);
  }

  /** Human-readable matchup summary ("Side A vs Side B"). */
  matchupPairLabel(factions: CampaignSettings["factions"]): string {
    return ShippedCatalog.instance.formatMatchupLabel(factions.a, factions.b);
  }

  /** Win-condition label for the stepper. */
  winConditionLabel(mode: WinCondition): string {
    return this.winLabels[mode];
  }

  /** Server win-condition slug from the stepper label. */
  winConditionFromLabel(label: string): WinCondition {
    const hit = (Object.entries(this.winLabels) as [WinCondition, string][]).find(
      ([, v]) => v === label,
    );
    return hit ? hit[0] : "all-planets";
  }

  /** Ordered win conditions for the stepper. */
  winConditionOptions(): WinCondition[] {
    return ["all-planets", "capital"];
  }

  /** Bot difficulty label for the stepper. */
  botDifficultyLabel(difficulty: BotDifficulty): string {
    return this.botDifficultyLabels[difficulty];
  }

  /** Ordered shared difficulty levels from Padawan to Master. */
  botDifficultyOptions(): readonly BotDifficulty[] {
    return BOT_DIFFICULTIES;
  }

  /** Next or previous bot difficulty preset without wrapping past ends. */
  stepBotDifficulty(current: BotDifficulty, dir: -1 | 1): BotDifficulty {
    const idx = BOT_DIFFICULTIES.indexOf(current);
    const start = idx < 0 ? BOT_DIFFICULTIES.indexOf("knight") : idx;
    const nextIdx = Math.max(0, Math.min(BOT_DIFFICULTIES.length - 1, start + dir));
    return BOT_DIFFICULTIES[nextIdx] ?? "knight";
  }

  /** Inclusive max-ships bounds from GameplayConfigSchema. */
  maxShipsRange(): { min: number; max: number } {
    return { min: 1, max: 16 };
  }

  /** Next ship cap, clamped to the schema range. */
  stepMaxShips(current: number, dir: -1 | 1): number {
    const { min, max } = this.maxShipsRange();
    return Math.min(max, Math.max(min, current + dir));
  }

  /** Next comeback threshold, from Off (0) to the schema's most losses. */
  stepComebackLosses(current: number, dir: -1 | 1): number {
    return Math.min(COMEBACK_LOSSES_MAX, Math.max(0, current + dir));
  }

  /** The comeback threshold as the settings row shows it: Off, or a count of losses. */
  comebackLossesLabel(losses: number): string {
    if (losses <= 0) return "Off";
    return `${losses} ${losses === 1 ? "loss" : "losses"}`;
  }

  /** Drops capital win when the selected galaxy has no capitals. */
  gatedWinCondition(
    win: WinCondition,
    supportsCapitals: boolean,
  ): WinCondition {
    if (win === "capital" && !supportsCapitals) return "all-planets";
    return win;
  }

  /** Turn timer minutes shown in the options row. */
  turnMinutesFromSeconds(seconds: number): number {
    return Math.round(seconds / 60);
  }

  /** Server turnSeconds from whole minutes in the slider. */
  turnSecondsFromMinutes(minutes: number): number {
    return minutes * 60;
  }

  /** Galaxy picker line: planet count and display name. */
  galaxyPickerLabel(name: string, planetCount: number): string {
    return `${planetCount} planets · ${name}`;
  }

  /** Validates a full settings object (including galaxy/matchup EraLock compatibility) and returns field errors. */
  validate(settings: unknown, singleplayer = false): SettingsFieldErrors {
    const parsed = CampaignSettingsSchema.safeParse(settings);
    if (!parsed.success) return this.errorsFromZod(parsed.error);
    const coverageIssues = ShippedCatalog.instance.validateMatchupCoverage(
      parsed.data.galaxyId,
      parsed.data.factions.a,
      parsed.data.factions.b,
      singleplayer,
      !parsed.data.expandedMaps,
    );
    if (coverageIssues.length > 0) {
      return { matchup: coverageIssues[0] };
    }
    return {};
  }

  /** Validates a patch merged onto current settings, including nested factions & gameplay patches. */
  validatePatch(
    current: CampaignSettings,
    patch: Record<string, unknown>,
    singleplayer = false,
  ): SettingsFieldErrors {
    const { gameplay: gameplayPatch, factions: factionsPatch, ...rest } = patch;
    const merged: Record<string, unknown> = { ...current, ...rest };
    if (factionsPatch !== undefined && typeof factionsPatch === "object" && factionsPatch !== null) {
      merged.factions = {
        ...current.factions,
        ...(factionsPatch as Record<string, unknown>),
      };
    }
    if (gameplayPatch !== undefined) {
      try {
        merged.gameplay = mergeGameplay(current.gameplay, gameplayPatch);
      } catch (err) {
        if (err && typeof err === "object" && "issues" in err) {
          const issues = (err as z.ZodError).issues.map((issue) => ({
            ...issue,
            path: ["gameplay", ...issue.path],
          }));
          return this.errorsFromZod({ issues } as z.ZodError);
        }
        return { gameplay: err instanceof Error ? err.message : String(err) };
      }
    }
    return this.validate(merged, singleplayer);
  }

  /** Parses settings strictly; throws zod error on failure. */
  parseStrict(settings: unknown): CampaignSettings {
    return CampaignSettingsSchema.parse(settings);
  }

  /** Flattens zod issues into one message per top-level or gameplay field. */
  private errorsFromZod(error: z.ZodError): SettingsFieldErrors {
    const out: SettingsFieldErrors = {};
    for (const issue of error.issues) {
      const key = issue.path[0];
      if (typeof key !== "string") continue;
      if (key === "gameplay") {
        const nested = issue.path[1];
        if (nested === "elections") out.elections ??= issue.message;
        else if (nested === "maxShips") out.maxShips ??= issue.message;
        else if (nested === "turnSeconds") out.turnSeconds ??= issue.message;
        else if (nested === "startingUnits") out.startingCredits ??= issue.message;
        else if (nested === "scale") out.rewardScalePercent ??= issue.message;
        else out.gameplay ??= issue.message;
        continue;
      }
      if (
        key === "name" ||
        key === "factions" ||
        key === "galaxyId" ||
        key === "winCondition" ||
        key === "maxPlayers" ||
        key === "botDifficulty" ||
        key === "mods"
      ) {
        out[key] ??= issue.message;
      }
    }
    return out;
  }
}
