// Import, export, patch, and resolved-credit helpers for a gameplay config file.
import { Result } from "true-myth";
import type { FactionItemCategory } from "@shared/faction/sharedRules.js";
import { Economy, type ContentMods } from "@shared/gameplay/economy.js";
import {
  DEFAULT_GAMEPLAY,
  GameplayConfigSchema,
  mergeGameplay,
  type GameplayConfig,
} from "@shared/gameplay/schema.js";

/** One zod issue from a gameplay JSON parse or patch. */
export type GameplayParseError = { path: string; message: string };

/** Client-facing gameplay config import/export and resolved credit values. */
export class GameplayConfigService {
  private static _instance: GameplayConfigService | undefined;

  private constructor() {}

  /** Shared gameplay config service. */
  static get instance(): GameplayConfigService {
    GameplayConfigService._instance ??= new GameplayConfigService();
    return GameplayConfigService._instance;
  }

  /** Shipped default used when the host has not imported a file. */
  defaultConfig(): GameplayConfig {
    return structuredClone(DEFAULT_GAMEPLAY);
  }

  /** Parses a JSON string with GameplayConfigSchema and returns typed errors. */
  parseJson(text: string): Result<GameplayConfig, GameplayParseError[]> {
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch (err) {
      return Result.err([
        {
          path: "(file)",
          message: err instanceof Error ? err.message : "Invalid JSON",
        },
      ]);
    }
    return this.parse(raw);
  }

  /** Validates an already-parsed value. */
  parse(raw: unknown): Result<GameplayConfig, GameplayParseError[]> {
    const parsed = GameplayConfigSchema.safeParse(raw);
    if (parsed.success) return Result.ok(parsed.data);
    return Result.err(
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join(".") : "(root)",
        message: issue.message,
      })),
    );
  }

  /** Pretty-prints a config for export. */
  stringify(config: GameplayConfig): string {
    return `${JSON.stringify(config, null, 2)}\n`;
  }

  /** Deep-merges a patch onto a config. A full imported file replaces it. */
  applyPatch(current: GameplayConfig, patch: unknown): Result<GameplayConfig, GameplayParseError[]> {
    try {
      return Result.ok(mergeGameplay(current, patch));
    } catch (err) {
      return Result.err([
        {
          path: "gameplay",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  }

  /** Shop credits for one faction item after rounding. */
  itemCredits(
    config: GameplayConfig,
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    return Economy.instance.creditsForItem(
      factionId,
      itemId,
      category,
      config,
      enemyFactionId,
      mods,
    );
  }

  /** Ship-build credits after rounding. */
  shipCredits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return Economy.instance.creditsForShip(config, factionId, enemyFactionId);
  }

  /** Starting treasury credits after rounding. */
  startingCredits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return Economy.instance.startingCredits(config, factionId, enemyFactionId);
  }

  /** Rounded credits for each rung of a tiered shop row. */
  tierCredits(
    config: GameplayConfig,
    tierId: string,
    factionId?: string,
    enemyFactionId?: string,
  ): number[] {
    const ladder = Economy.instance.tierLadder(tierId, config, factionId, enemyFactionId);
    return ladder.map((_, index) =>
      Economy.instance.creditsForTier(tierId, index, config, factionId, enemyFactionId),
    );
  }

  /** Win credits for a planet multiplier (no bonuses). */
  winCredits(
    config: GameplayConfig,
    winMultiplier: number,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return Economy.instance.round(
      Economy.instance.winRewardUnits(config, factionId, enemyFactionId) * winMultiplier,
      config,
    );
  }

  /** Loss credits for a planet multiplier (no bonuses). */
  lossCredits(
    config: GameplayConfig,
    lossMultiplier: number,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return Economy.instance.round(
      Economy.instance.lossRewardUnits(config, factionId, enemyFactionId) * lossMultiplier,
      config,
    );
  }
}
