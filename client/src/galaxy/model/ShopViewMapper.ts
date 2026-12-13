// Groups the server's shop rows by category tab and adds buy notifications from events.
import type { EventLog } from "../../net/EventLog.js";
import type { ShopItemView, ShopView } from "../../net/wire/view.js";
import { EffectFeed } from "./EffectFeed.js";
import { TIER_NEUTRAL_COLOR } from "./presentation.js";
import type { ShopCardView, ShopViewState, TieredUpgradeView } from "./types.js";

type UnitRow = Extract<ShopItemView, { kind: "unit" }>;
type UpgradeRow = Extract<ShopItemView, { kind: "upgrade" }>;

/** Builds shop tab data from the viewer side's shop view. */
export class ShopViewMapper {
  private static _instance: ShopViewMapper | undefined;

  private constructor() {}

  /** Shared shop view mapper. */
  static get instance(): ShopViewMapper {
    ShopViewMapper._instance ??= new ShopViewMapper();
    return ShopViewMapper._instance;
  }

  /** Maps rows into category tabs, cards, and upgrade ladders. */
  map(shop: ShopView, events: EventLog): ShopViewState {
    const cardsByCategory: Record<string, ShopCardView[]> = {};
    const upgradesByCategory: Partial<Record<string, TieredUpgradeView[]>> = {};
    for (const [id] of shop.categories) cardsByCategory[id] = [];
    for (const item of shop.items) {
      if (item.kind === "unit") (cardsByCategory[item.category] ??= []).push(this.card(item));
      else (upgradesByCategory[item.category] ??= []).push(this.upgrade(item));
    }
    return {
      side: shop.side,
      factionId: shop.factionId,
      categories: shop.categories.map(([id, label]) => ({ id, label })),
      cardsByCategory,
      upgradesByCategory,
      myVoteItemId: shop.myVote,
      events: EffectFeed.instance.shopBuys(events, shop.side),
    };
  }

  /** One unit card. */
  private card(item: UnitRow): ShopCardView {
    return {
      id: item.id,
      name: item.name,
      cost: item.cost,
      owned: item.owned,
      boughtThisRound: item.boughtThisRound,
      boughtSpendThisRound: item.spentThisRound,
      votes: item.votes,
      myVote: item.myVote,
      category: item.category,
      lockPlanet: item.lockPlanet ?? undefined,
      unlockMode: item.unlockMode,
      packSize: item.packSize,
      botOwned: item.botOwned,
      botPackSize: item.botPackSize,
      botBoughtThisRound: item.botBoughtThisRound,
      unlimited: item.unlimited,
      comeback: item.comeback,
      finished: item.finished,
    };
  }

  /** One upgrade ladder. */
  private upgrade(item: UpgradeRow): TieredUpgradeView {
    return {
      id: item.id,
      name: item.name,
      tiers: item.tiers.map((tier) => ({
        label: tier.label,
        price: tier.price,
        color: tier.color ?? TIER_NEUTRAL_COLOR,
        ...(tier.unlockRank !== null ? { unlockRank: tier.unlockRank } : {}),
      })),
      ownedIndex: item.ownedIndex,
      boughtThisRound: item.boughtThisRound,
      boughtSpendThisRound: item.spentThisRound,
      votes: item.votes,
      myVote: item.myVote,
      labelPrefix: item.labelPrefix ?? undefined,
      category: item.category,
      lockPlanet: item.lockPlanet ?? undefined,
      ...(item.comebackIndex !== null ? { comebackIndex: item.comebackIndex } : {}),
      finished: item.finished,
    };
  }
}
