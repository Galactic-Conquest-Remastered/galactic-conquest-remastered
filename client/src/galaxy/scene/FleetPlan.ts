// Pure builder for one ship's banner rows: that ship's order plus the split of player votes.
import type { FleetShipOrderView } from "../model/types.js";

export type FleetPlanKind = "move";

export type FleetPlanRow = {
  id: string;
  kind: FleetPlanKind;
  /** Banner text: the destination planet name. */
  label: string;
  /** Players behind this plan, or null when the faction is too small for counts. */
  count: number | null;
  voters: number;
  /** True for the commander's binding order. */
  lead: boolean;
};

export type FleetPlanInput = {
  /** Ship the banner is about. Null hides the commander row. */
  fleetId: string | null;
  /** That ship's current order, including an in-flight optimistic order. */
  order: FleetShipOrderView | null;
  /** Advisory vote tallies keyed by planet id or "hold". */
  votes?: Record<string, number>;
  /** Connected players on the viewer side. */
  voters: number;
  nameOf: (planetId: string) => string;
};

const MAX_VOTE_ROWS = 3;

/** Builds banner rows; an empty list means the fleet still needs orders. */
export class FleetPlan {
  static readonly instance = new FleetPlan();

  /** Commander row for this ship first, then each other plan by vote count. */
  build(input: FleetPlanInput): FleetPlanRow[] {
    const showCounts = input.voters > 1;
    const tally = { ...(input.votes ?? {}) };
    const rows: FleetPlanRow[] = [];
    const leadKey = this.leadKey(input.order);

    if (leadKey !== null && input.fleetId) {
      const own = 1 + (tally[leadKey] ?? 0);
      delete tally[leadKey];
      rows.push({
        id: `lead:${input.fleetId}:${leadKey}`,
        kind: "move",
        label: input.nameOf(leadKey),
        count: showCounts ? own : null,
        voters: input.voters,
        lead: true,
      });
    }

    if (showCounts) {
      const others = Object.entries(tally)
        .filter(([, count]) => count > 0)
        .map(([key, count]) => ({ key, count, label: input.nameOf(key) }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, MAX_VOTE_ROWS);
      for (const row of others) {
        rows.push({
          id: `vote:${row.key}`,
          kind: "move",
          label: row.label,
          count: row.count,
          voters: input.voters,
          lead: false,
        });
      }
    }
    return rows;
  }

  /** Plan key for a ship's order, or null when it has none. */
  private leadKey(order: FleetShipOrderView | null): string | null {
    if (!order || order.kind !== "move") return null;
    return order.to;
  }
}
