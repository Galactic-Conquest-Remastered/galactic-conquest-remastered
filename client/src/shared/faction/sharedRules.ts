// Faction-specific shop category ids shared by faction JSON and validation.
import { z } from "zod";

/** Categories that appear on per-faction item rows (not global tiered shop rows). */
export const FactionItemCategorySchema = z.enum([
  "reinforcements",
  "vehicles",
  "heroes",
]);

export type FactionItemCategory = z.infer<typeof FactionItemCategorySchema>;

/** Kebab-case slug pattern for faction and item ids in JSON files. */
export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Trooper classes that own a gun-tier ladder. */
export const TrooperClassSchema = z.enum([
  "assault",
  "heavy",
  "officer",
  "specialist",
]);

export type TrooperClass = z.infer<typeof TrooperClassSchema>;
