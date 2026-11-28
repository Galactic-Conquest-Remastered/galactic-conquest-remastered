// Ids, sides, quantities, and per-side pairs shared by every wire message (mirrors gc-domain/gc-content serde).
import { z } from "zod";

/** A side slot. */
export const SideSchema = z.enum(["a", "b"]);
export type Side = z.infer<typeof SideSchema>;

/** A seat id: a decimal string. */
export const PlayerIdSchema = z.string().regex(/^\d+$/);
export type PlayerId = z.infer<typeof PlayerIdSchema>;

/** A ship id within one side: a decimal string. */
export const ShipIdSchema = z.string().regex(/^\d+$/);
export type ShipId = z.infer<typeof ShipIdSchema>;

/** A planet id from the galaxy file. */
export const PlanetIdSchema = z.string().min(1);
export type PlanetId = z.infer<typeof PlanetIdSchema>;

/** A kebab-case content id (faction, galaxy, shop item). */
export const SlugSchema = z.string().min(1);
export type Slug = z.infer<typeof SlugSchema>;

/** Milliseconds since the Unix epoch on the server clock. */
export const MillisSchema = z.number().int().nonnegative();
export type Millis = z.infer<typeof MillisSchema>;

/** A non-negative whole credit amount. */
export const CreditsSchema = z.number().int().nonnegative();
export type Credits = z.infer<typeof CreditsSchema>;

/** A count that never goes negative. */
export const CountSchema = z.number().int().nonnegative();

/** Campaign phase names. */
export const PhaseNameSchema = z.enum(["lobby", "planning", "battle", "gameover"]);
export type PhaseName = z.infer<typeof PhaseNameSchema>;

/** Player or observer. */
export const RoleSchema = z.enum(["player", "observer"]);
export type Role = z.infer<typeof RoleSchema>;

/** One value per side, keyed `a` and `b`. */
export function perSide<T extends z.ZodType>(value: T) {
  return z.object({ a: value, b: value });
}
