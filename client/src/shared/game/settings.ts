// Host campaign settings schema; never includes join passwords (G is broadcast).
import { z } from "zod";
import { CampaignDefaults } from "../config/campaignDefaults.js";
import { DEFAULT_GALAXY_ID } from "../galaxy/defaults.js";
import {
  DEFAULT_GAMEPLAY,
  ElectionSettingsSchema,
  GameplayConfigSchema,
  mergeGameplay,
  type GameplayConfig,
} from "../gameplay/index.js";
import type { GameDeps } from "./gameDeps.js";

export { ElectionSettingsSchema };
export type { GameplayConfig };

export const GalaxyIdSchema = z
  .string()
  .min(1)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Galaxy id must be a kebab-case slug",
  );

export const FactionIdSchema = z
  .string()
  .min(1)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Faction id must be a kebab-case slug",
  );

export const CampaignFactionsSchema = z
  .object({
    a: FactionIdSchema,
    b: FactionIdSchema,
  })
  .superRefine((value, ctx) => {
    if (value.a === value.b) {
      ctx.addIssue({
        code: "custom",
        message: "Side A and Side B must use different factions",
        path: ["b"],
      });
    }
  });

export type CampaignFactions = z.infer<typeof CampaignFactionsSchema>;

export const WinConditionSchema = z.enum(["all-planets", "capital"]);

export type WinCondition = z.infer<typeof WinConditionSchema>;

/** Side rule for players who join after the start: the smaller side, or their own pick. */
export const LateJoinSchema = z.enum(["auto-balance", "player-chooses"]);

export type LateJoin = z.infer<typeof LateJoinSchema>;

/** Fewest and most players a campaign allows; the count moves in steps of 2. */
export const PLAYER_RANGE = { min: 2, max: 64, step: 2 } as const;

/** Clamps a saved player cap into the range and even steps, rounding down. */
export function snapPlayerCap(players: number): number {
  const clamped = Math.min(PLAYER_RANGE.max, Math.max(PLAYER_RANGE.min, Math.floor(players)));
  return clamped - (clamped % PLAYER_RANGE.step);
}

/** Battle size when bots fill to capacity: each mode's vanilla count, or max players in every mode. */
export const BattleSizeSchema = z.enum(["vanilla", "custom"]);

export type BattleSize = z.infer<typeof BattleSizeSchema>;

export const ModEntrySchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    fileSize: z.number().int().nonnegative().optional(),
  })
  .strict();

export type ModEntry = z.infer<typeof ModEntrySchema>;

/** Bot aim range and default: Kyber's `AutoPlayers.AimNoiseScale`, where 0 never misses (mirrors gc-domain `MAX_BOT_AIM`). */
export const BOT_AIM = { min: 0, max: 6, default: 3 } as const;

/** The AI's battle income as a percent of a player's (mirrors gc-domain `AI_INCOME_RANGE`). */
export const AI_INCOME = { min: 100, max: 500, step: 50, default: 250 } as const;

/** The bot aim each difficulty of 0.1.1 sent to Kyber. */
const RETIRED_BOT_AIM: Record<string, number> = { padawan: 4, hard: 4, knight: 3, master: 2 };

/** Rewrites retired settings: 0.1.1's `botDifficulty` and `cruelAi` as the bot aim and AI income they gave, and `debugSkipBattles` as `battleCheats`. Settings with one bot aim give it to the enemy's bots too. */
export function upgradeRetiredSettings(saved: Record<string, unknown>): Record<string, unknown> {
  const { botDifficulty, cruelAi, debugSkipBattles, ...rest } = saved;
  const aim = typeof botDifficulty === "string" ? RETIRED_BOT_AIM[botDifficulty] : undefined;
  const upgraded: Record<string, unknown> = {
    ...(aim === undefined ? {} : { botAim: aim }),
    ...(typeof cruelAi === "boolean" ? { aiIncomePercent: cruelAi ? 350 : 200 } : {}),
    ...(typeof debugSkipBattles === "boolean" ? { battleCheats: debugSkipBattles } : {}),
    ...rest,
  };
  return upgraded.botAim === undefined ? upgraded : { enemyBotAim: upgraded.botAim, ...upgraded };
}

/** Most battle losses in a row the comeback setting may ask for (mirrors gc-domain `MAX_COMEBACK_LOSSES`). */
export const COMEBACK_LOSSES_MAX = 10;

export const CampaignSettingsSchema = z.object({
  name: z.string().default("New campaign"),
  factions: CampaignFactionsSchema.default({
    a: "rebel-alliance",
    b: "galactic-empire",
  }),
  /** Experimental: battles on any world under the matchup's EraLock (needs IOI). Off (default) plays native maps: every battle on a world of the matchup's era, no EraLock; needs a same-era matchup. */
  expandedMaps: z.boolean().default(false),
  galaxyId: GalaxyIdSchema.default(DEFAULT_GALAXY_ID),
  winCondition: WinConditionSchema.default("all-planets"),
  maxPlayers: z
    .number()
    .int()
    .min(PLAYER_RANGE.min)
    .max(PLAYER_RANGE.max)
    .multipleOf(PLAYER_RANGE.step)
    .default(PLAYER_RANGE.max),
  battleSize: BattleSizeSchema.default("vanilla"),
  lateJoin: LateJoinSchema.default("auto-balance"),
  allowAiReinforcements: z.boolean().default(true),
  botFillTeams: z.boolean().default(false),
  botFillCapacity: z.boolean().default(true),
  /** Every bot in PvP; the bots on the players' side in singleplayer and co-op. */
  botAim: z.number().int().min(BOT_AIM.min).max(BOT_AIM.max).default(BOT_AIM.default),
  /** The AI side's bots in singleplayer and co-op; PvP ignores it. */
  enemyBotAim: z.number().int().min(BOT_AIM.min).max(BOT_AIM.max).default(BOT_AIM.default),
  /** Singleplayer: the percent of each battle credit the AI earns. */
  aiIncomePercent: z.number().int().min(AI_INCOME.min).max(AI_INCOME.max).default(AI_INCOME.default),
  /** Debug: dev builds show Win and Surrender on every live battle. */
  battleCheats: z.boolean().default(false),
  /** Off removes the shop for every player and the AI. */
  shopEnabled: z.boolean().default(true),
  /** Battle losses in a row (attacks and defences) that give a side the comeback bonus until it next wins; 0 is off. */
  comebackAfterLosses: z.number().int().min(0).max(COMEBACK_LOSSES_MAX).default(4),
  mods: z.array(ModEntrySchema).default([]),
  gameplay: GameplayConfigSchema.default(DEFAULT_GAMEPLAY),
});

export type CampaignSettings = z.infer<typeof CampaignSettingsSchema>;

/** Fully defaulted settings used when the host sends an empty campaign block. */
export const DEFAULT_SETTINGS: CampaignSettings = CampaignSettingsSchema.parse(
  CampaignDefaults.instance.campaignPartial(),
);

/** Parses and merges host campaign settings blobs. */
export class CampaignSettingsRules {
  private static _instance: CampaignSettingsRules | undefined;

  private constructor() {}

  /** Shared campaign settings helper instance. */
  static get instance(): CampaignSettingsRules {
    if (!CampaignSettingsRules._instance) {
      CampaignSettingsRules._instance = new CampaignSettingsRules();
    }
    return CampaignSettingsRules._instance;
  }

  /** Parses partial host input, applies defaults, and enforces schema rules. */
  parse(input: unknown): CampaignSettings {
    const merged = CampaignDefaults.instance.mergeCampaignSettings(
      typeof input === "object" && input !== null
        ? (input as Record<string, unknown>)
        : undefined,
    );
    return CampaignSettingsSchema.parse(merged);
  }

  /** Deep-merges a patch (factions and gameplay nested) then re-parses the full settings object. */
  mergePatch(
    current: CampaignSettings,
    patch: unknown,
    deps?: GameDeps,
  ): CampaignSettings {
    const src =
      patch && typeof patch === "object" && !Array.isArray(patch)
        ? (patch as Record<string, unknown>)
        : {};
    const { gameplay: gameplayPatch, factions: factionsPatch, ...rest } = src;
    const base: Record<string, unknown> = { ...current, ...rest };
    if (factionsPatch && typeof factionsPatch === "object" && !Array.isArray(factionsPatch)) {
      base.factions = { ...current.factions, ...(factionsPatch as Record<string, unknown>) };
    }
    if (gameplayPatch !== undefined) {
      base.gameplay = mergeGameplay(current.gameplay, gameplayPatch);
    }
    const next = this.parse(base);
    if (deps) {
      const settingsErr = deps.validateCampaignSettings(next);
      if (settingsErr) {
        throw new Error(settingsErr);
      }
    }
    return next;
  }
}
