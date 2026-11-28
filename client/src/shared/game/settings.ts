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

/** True for an https URL on a Nexus Mods host (thumbnails only load from there). */
function isNexusImage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && /(^|\.)nexusmods\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export const ModEntrySchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    // Absent for a mod without a Nexus link, which only a singleplayer campaign lists.
    nexusModId: z.number().int().positive().optional(),
    nexusFileId: z.number().int().positive().optional(),
    fileSize: z.number().int().nonnegative().optional(),
    pictureUrl: z
      .string()
      .max(512)
      .refine(isNexusImage, "Thumbnail must be an https nexusmods.com image")
      .optional(),
  })
  .strict();

export type ModEntry = z.infer<typeof ModEntrySchema>;

/** The shared difficulty levels: each sets the campaign AI and Kyber's bot aim together. */
export const BOT_DIFFICULTIES = ["padawan", "knight", "master"] as const;

export const BotDifficultySchema = z.preprocess(
  (val) => (val === "hard" ? "padawan" : val),
  z.enum(BOT_DIFFICULTIES),
);

export type BotDifficulty = z.infer<typeof BotDifficultySchema>;

/** Maps the shared difficulty to Kyber's `AutoPlayers.AimNoiseScale`; padawan keeps knight-level bots. */
export const BOT_DIFFICULTY_AIM_NOISE: Record<BotDifficulty, number> = {
  padawan: 3,
  knight: 3,
  master: 2,
};

/** Returns Kyber's `AutoPlayers.AimNoiseScale` for a bot difficulty preset. */
export function botAimNoiseScale(difficulty: BotDifficulty = "knight"): number {
  return BOT_DIFFICULTY_AIM_NOISE[difficulty];
}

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
  allowAiReinforcements: z.boolean().default(false),
  botFillTeams: z.boolean().default(false),
  botFillCapacity: z.boolean().default(false),
  botDifficulty: BotDifficultySchema.default("knight"),
  /** Singleplayer: the AI starts with and earns more credits, x2 padawan, x3 knight, x4 master. */
  cruelAi: z.boolean().default(false),
  /** Debug flag: skips Battlefront/Kyber launch and auto-wins battles for the host side. */
  debugSkipBattles: z.boolean().default(false),
  /** Off removes the shop for every player and the AI. */
  shopEnabled: z.boolean().default(true),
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
