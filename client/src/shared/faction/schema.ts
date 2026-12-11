// Zod schemas for faction definitions, shop rules, and merged catalog data.
import { z } from "zod";
import { FactionItemCategorySchema, SLUG_REGEX } from "./sharedRules.js";

/** One unlockable gun and the shop rung that first grants it. */
export const WeaponTierRowSchema = z.object({
  bit: z.number().int().min(0),
  tier: z.number().int().min(1).max(4),
  name: z.string().optional(),
});

export type WeaponTierRow = z.infer<typeof WeaponTierRowSchema>;

/** Per-class gun ladders. Shop gun-tier 0 is the default class gun (no bit). */
export const WeaponTiersByClassSchema = z.object({
  assault: z.array(WeaponTierRowSchema).default([]),
  heavy: z.array(WeaponTierRowSchema).default([]),
  officer: z.array(WeaponTierRowSchema).default([]),
  specialist: z.array(WeaponTierRowSchema).default([]),
});

export type WeaponTiersByClass = z.infer<typeof WeaponTiersByClassSchema>;

export const FACTION_SCHEMA_VERSION = 1 as const;
export const SHOP_RULES_SCHEMA_VERSION = 1 as const;
export const WEAPON_TIERS_SCHEMA_VERSION = 1 as const;

/** Built-in weapon-tiers.json: class ladders plus schema version. */
export const WeaponTiersFileSchema = WeaponTiersByClassSchema.extend({
  schemaVersion: z.literal(WEAPON_TIERS_SCHEMA_VERSION),
});

export type WeaponTiersFile = z.infer<typeof WeaponTiersFileSchema>;

const slugId = z
  .string()
  .min(1)
  .regex(SLUG_REGEX, "Id must be a kebab-case slug");

export const FactionItemSchema = z.object({
  id: slugId,
  name: z.string().min(1),
  category: FactionItemCategorySchema,
  /** The mod the item exists in; the shop offers it only when the campaign's mod list has that mod. */
  requires: z.literal("battlefront-plus").optional(),
  kyber: z
    .object({
      kits: z.array(z.string().min(1)).default([]),
    })
    .optional(),
});

export type FactionItem = z.infer<typeof FactionItemSchema>;

/** Structural faction JSON shape before cross-field refinement. */
export const FactionDefinitionStructuralSchema = z.object({
  schemaVersion: z.literal(FACTION_SCHEMA_VERSION),
  id: slugId,
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  items: z.array(FactionItemSchema).min(1),
  kyber: z
    .object({
      fallbackKit: z.string().min(1).optional(),
    })
    .optional(),
});

export type FactionDefinitionStructural = z.infer<
  typeof FactionDefinitionStructuralSchema
>;

export type NormalizedFactionDefinition = FactionDefinitionStructural;

/** Cross-field faction rules including optional file stem match. */
function refineFactionCrossFields(
  data: FactionDefinitionStructural,
  ctx: z.RefinementCtx,
  fileStem?: string,
): void {
  if (fileStem !== undefined && data.id !== fileStem) {
    ctx.addIssue({
      code: "custom",
      message: `Faction id "${data.id}" must match file stem "${fileStem}"`,
      path: ["id"],
    });
  }

  const itemIds = new Set<string>();
  for (const [index, item] of data.items.entries()) {
    if (itemIds.has(item.id)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate item id "${item.id}"`,
        path: ["items", index, "id"],
      });
    }
    itemIds.add(item.id);
  }
}

export const NormalizedFactionSchema =
  FactionDefinitionStructuralSchema.superRefine((data, ctx) => {
    refineFactionCrossFields(data, ctx);
  });

export const FileUpgradeTierSchema = z.object({
  label: z.string().min(1),
  color: z.string().min(1).optional(),
  /** Native BF2 rank this shop rung grants (star-unlocks). */
  unlockRank: z.number().int().nonnegative().optional(),
});

export type FileUpgradeTier = z.infer<typeof FileUpgradeTierSchema>;

export const UpgradeTierSchema = FileUpgradeTierSchema.extend({
  price: z.number().int().nonnegative(),
  /** Unrounded price; shop discounts cut this, then round. Absent on older saves (falls back to `price`). */
  exactPrice: z.number().nonnegative().optional(),
});

export type UpgradeTier = z.infer<typeof UpgradeTierSchema>;

export const ShopCategoryEntrySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const FileTieredShopItemSchema = z.object({
  id: slugId,
  name: z.string().min(1),
  category: z.string().min(1),
  tiers: z.array(FileUpgradeTierSchema).min(1),
  labelPrefix: z.string().min(1).optional(),
});

export type FileTieredShopItem = z.infer<typeof FileTieredShopItemSchema>;

export const TieredShopItemSchema = FileTieredShopItemSchema.extend({
  tiers: z.array(UpgradeTierSchema).min(1),
});

export type TieredShopItem = z.infer<typeof TieredShopItemSchema>;

export const ShopRulesSchema = z
  .object({
    schemaVersion: z.literal(SHOP_RULES_SCHEMA_VERSION),
    categories: z.array(ShopCategoryEntrySchema).min(1),
    tiered: z.array(FileTieredShopItemSchema),
  })
  .superRefine((data, ctx) => {
    const categoryIds = new Set<string>();
    for (const [index, entry] of data.categories.entries()) {
      if (categoryIds.has(entry.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate category id "${entry.id}"`,
          path: ["categories", index, "id"],
        });
      }
      categoryIds.add(entry.id);
    }

    const tieredIds = new Set<string>();
    for (const [index, item] of data.tiered.entries()) {
      if (tieredIds.has(item.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate tiered item id "${item.id}"`,
          path: ["tiered", index, "id"],
        });
      }
      tieredIds.add(item.id);

      if (!categoryIds.has(item.category)) {
        ctx.addIssue({
          code: "custom",
          message: `Tiered item category "${item.category}" is not listed in categories`,
          path: ["tiered", index, "category"],
        });
      }
    }
  });

export type ShopRules = z.infer<typeof ShopRulesSchema>;

export const ShopUnitItemSchema = z.object({
  id: slugId,
  name: z.string().min(1),
  category: z.string().min(1),
  cost: z.number().int().nonnegative(),
  /** Unrounded cost; shop discounts cut this, then round. Absent on older saves (falls back to `cost`). */
  exactCost: z.number().nonnegative().optional(),
});

export type ShopUnitItem = z.infer<typeof ShopUnitItemSchema>;

export const ShopCatalogItemSchema = z.union([
  ShopUnitItemSchema,
  TieredShopItemSchema,
]);

export type ShopCatalogItem = z.infer<typeof ShopCatalogItemSchema>;

export const ShopCatalogDataSchema = z.object({
  items: z.array(ShopCatalogItemSchema),
});

export type ShopCatalogData = z.infer<typeof ShopCatalogDataSchema>;

/** Parses faction JSON with cross-field rules and an optional file stem. */
export class FactionSchemaFactory {
  /** Safe-parse wrapper returning zod issues. */
  static safeParseFile(
    raw: unknown,
    fileStem?: string,
  ): z.ZodSafeParseResult<NormalizedFactionDefinition> {
    return NormalizedFactionSchema.superRefine((data, ctx) => {
      refineFactionCrossFields(data, ctx, fileStem);
    }).safeParse(raw);
  }

  /** Parses faction JSON or throws. */
  static parseFile(raw: unknown, fileStem?: string): NormalizedFactionDefinition {
    const result = FactionSchemaFactory.safeParseFile(raw, fileStem);
    if (!result.success) {
      throw result.error;
    }
    return result.data;
  }
}
