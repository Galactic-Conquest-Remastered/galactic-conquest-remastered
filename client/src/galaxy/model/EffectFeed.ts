// Turns received events into the effect feeds the map animates: destructions, captures, shop buys, and ledger lines.
import type { EventLog, LoggedEvent } from "../../net/EventLog.js";
import type { CampaignEvent, IncomeSource, Purchase } from "../../net/wire/events.js";
import type { Side } from "../../net/wire/primitives.js";
import type { LedgerChangeView, PlanetCaptureView, ShopBuyEventView, ShipDestructionView } from "./types.js";

/** Income line text per source; `planet` is the world's display name. */
const INCOME_LABEL: Record<IncomeSource, (planet: string) => string> = {
  conquered: (planet) => `Conquered ${planet}`,
  captured: (planet) => `Captured ${planet}`,
  attackLost: (planet) => `Lost battle at ${planet}`,
  defended: (planet) => `Defended ${planet}`,
  trade: () => "Trade hubs",
};

/** Reads one event log into the shapes `MotionGate`, the FX, and the shop toasts consume. */
export class EffectFeed {
  private static _instance: EffectFeed | undefined;

  private constructor() {}

  /** Shared feed reader. */
  static get instance(): EffectFeed {
    EffectFeed._instance ??= new EffectFeed();
    return EffectFeed._instance;
  }

  /** Ships destroyed, numbered by arrival. */
  destructions(log: EventLog, turn: number): ShipDestructionView[] {
    return log.entries.flatMap((entry) => {
      const event = entry.event;
      if (event.type !== "shipDestroyed") return [];
      const actor = this.actor(entry);
      return [
        {
          seq: entry.seq,
          turn,
          side: event.side,
          fleetId: event.ship,
          planetId: event.planet,
          fromPlanetId: this.movedFrom(entry, event.side, event.ship),
          ...(actor ? { actorSide: actor } : {}),
        },
      ];
    });
  }

  /** Planets that changed hands, numbered by arrival. */
  captures(log: EventLog, turn: number): PlanetCaptureView[] {
    return log.entries.flatMap((entry) => {
      const event = entry.event;
      if (event.type !== "planetCaptured") return [];
      const actor = this.actor(entry);
      return [
        { seq: entry.seq, turn, planetId: event.planet, fromSide: event.from, toSide: event.to, ...(actor ? { actorSide: actor } : {}) },
      ];
    });
  }

  /** The viewer side's shop purchases, numbered by arrival. */
  shopBuys(log: EventLog, side: Side): ShopBuyEventView[] {
    return log.entries.flatMap((entry) => {
      const event = entry.event;
      if (event.type !== "itemBought" || event.side !== side) return [];
      const { purchase } = event;
      return [
        {
          seq: entry.seq,
          itemId: purchase.item,
          itemName: purchase.name,
          ...(purchase.tierLabel !== undefined ? { tierLabel: purchase.tierLabel } : {}),
          ...(purchase.qty !== undefined ? { qty: purchase.qty } : {}),
          price: purchase.price,
          exhaustedForRound: purchase.exhausted,
        },
      ];
    });
  }

  /**
   * The viewer side's income, spending, and battle losses, numbered by arrival; `planetName` maps a planet id to its
   * display name.
   */
  ledgerChanges(log: EventLog, side: Side, planetName: (id: string) => string): LedgerChangeView[] {
    return log.entries.flatMap((entry): LedgerChangeView[] => {
      const event = entry.event;
      if (event.type === "creditsEarned" && event.side === side) {
        const label = INCOME_LABEL[event.source](event.planet ? planetName(event.planet) : "");
        return [{ seq: entry.seq, kind: "income", amount: event.amount, label, ...(event.planet ? { planetId: event.planet } : {}) }];
      }
      if (event.type === "itemBought" && event.side === side) {
        return [{ seq: entry.seq, kind: "spend", amount: -event.purchase.price, label: this.purchaseLabel(event.purchase) }];
      }
      if (event.type === "shipBuilt" && event.side === side) {
        return [{ seq: entry.seq, kind: "spend", amount: -event.price, label: `Ship at ${planetName(event.planet)}` }];
      }
      if (event.type === "stockLost" && event.side === side) {
        const label = event.owner === "bots" ? `${event.name} (Bots)` : event.name;
        const battle = entry.batch.find((other) => other.type === "battleEnded");
        return [{ seq: entry.seq, kind: "lost", count: event.count, label, ...(battle?.type === "battleEnded" ? { planetId: battle.fight.planet } : {}) }];
      }
      return [];
    });
  }

  /** Shop line text: name, tier, and pack size when more than one. */
  private purchaseLabel(purchase: Purchase): string {
    const tier = purchase.tierLabel ? ` ${purchase.tierLabel}` : "";
    const qty = purchase.qty !== undefined && purchase.qty > 1 ? ` ×${purchase.qty}` : "";
    return `${purchase.name}${tier}${qty}`;
  }

  // TODO(rust-view): events carry no actor side; the side whose move started the battle is read from the
  // batch's battleEnded fight (or the last shipMoved before it). See the cutover report.
  /** Side whose resolution step caused this event, from its own frame. */
  private actor(entry: LoggedEvent): Side | undefined {
    const later = entry.batch.slice(entry.index).find((event) => event.type === "battleEnded");
    if (later?.type === "battleEnded") return later.fight.attacker;
    const moved = [...entry.batch.slice(0, entry.index)].reverse().find((event) => event.type === "shipMoved");
    return moved?.type === "shipMoved" ? moved.side : undefined;
  }

  /** Where a destroyed ship jumped from in the same frame, if it moved. */
  private movedFrom(entry: LoggedEvent, side: Side, ship: string): string | null {
    const moved = entry.batch.find(
      (event): event is Extract<CampaignEvent, { type: "shipMoved" }> =>
        event.type === "shipMoved" && event.side === side && event.ship === ship,
    );
    return moved?.from ?? null;
  }
}
