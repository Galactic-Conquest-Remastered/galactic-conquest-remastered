// Pure shop portrait lookup keyed by catalog item id and faction.
import { SHOP_CARD_ART } from "../shopArt.js";

/** Resolves shop card art URLs with a stable fallback for unknown ids. */
export class ShopArtLookup {
  private static _instance: ShopArtLookup | undefined;

  private constructor() {}

  /** Shared shop art resolver. */
  static get instance(): ShopArtLookup {
    ShopArtLookup._instance ??= new ShopArtLookup();
    return ShopArtLookup._instance;
  }

  /** Collection-still URL for a catalog item, faction-specific when ids collide. */
  portraitUrl(itemId: string, factionId?: string): string | undefined {
    if (factionId) {
      const keyed = SHOP_CARD_ART[`${factionId}:${itemId}`];
      if (keyed) return keyed;
    }
    return SHOP_CARD_ART[itemId];
  }

  /** True when a dedicated portrait exists (not the generic fallback). */
  hasKnownArt(itemId: string, factionId?: string): boolean {
    return this.portraitUrl(itemId, factionId) !== undefined;
  }
}
