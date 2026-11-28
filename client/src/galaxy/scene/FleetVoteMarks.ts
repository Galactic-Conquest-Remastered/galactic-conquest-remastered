// Per-ship vote badges and the selected ship's destination rows.
import { neighborsOf, planetById, voteCounts } from "../model/galaxyHelpers.js";
import type {
  FleetShipOrderView,
  FleetShipView,
  GalaxyViewState,
  MyFleetVote,
  ShipVotesView,
  Side,
} from "../model/types.js";
import { FleetInteraction } from "./FleetInteraction.js";
import { FleetPlan, type FleetPlanRow } from "./FleetPlan.js";

/** Shown when another hull already sits on a destination. */
export const OCCUPIED_PLANET = "A fleet already occupies that planet.";

export type HullVoteBadge = {
  fleetId: string;
  rows: FleetPlanRow[];
  /** This viewer's vote is on this ship. */
  yours: boolean;
  /** This ship holds the side's one move or hold. */
  holdsMove: boolean;
  /** This viewer's target on this ship, when they voted here. */
  yourTarget: string | null;
  /** One tally line. The focused ship uses the full plan instead. */
  compact: boolean;
};

export type DestinationVoteRow = {
  key: string;
  label: string;
  votes: number;
  yours: boolean;
  blocked: string | null;
};

export type FleetVotePanel = {
  rows: DestinationVoteRow[];
  /** "Ord Mantell → Corellia", or null when this player has not voted. */
  mine: string | null;
  /** Ship that already has this turn's move or hold. */
  mover: string | null;
};

type PreviewInput = {
  state: GalaxyViewState;
  side: Side;
  focusId: string | null;
  focusOrder: FleetShipOrderView | null;
  viewerName: string;
  current: MyFleetVote | null;
  pending: MyFleetVote | null;
  voters: number;
};

/** Builds the map badges and the Move-fleet vote list from view state. */
export class FleetVoteMarks {
  static readonly instance = new FleetVoteMarks();

  /** Vote list with this viewer's in-flight cast applied. */
  previewVotes(
    ship: FleetShipView,
    viewerName: string,
    current: MyFleetVote | null,
    pending: MyFleetVote | null,
  ): ShipVotesView {
    if (!pending) return ship.votes;
    if (current && current.fleetId === pending.fleetId && current.target === pending.target) {
      return ship.votes;
    }
    const voters = ship.votes.voters.filter((voter) => {
      if (!current || current.fleetId !== ship.id) return true;
      return !(voter.name === viewerName && voter.target === current.target);
    });
    if (pending.fleetId === ship.id) {
      voters.push({ name: viewerName || "You", target: pending.target });
    }
    voters.sort((a, b) => a.name.localeCompare(b.name) || a.target.localeCompare(b.target));
    const myVote =
      pending.fleetId === ship.id
        ? pending.target
        : current?.fleetId === ship.id
          ? null
          : ship.votes.myVote;
    return { count: voters.length, myVote, voters };
  }

  /** Full plan on the focused hull; count and leading destination on the others. */
  badges(input: PreviewInput): HullVoteBadge[] {
    const fleet = input.state.fleets.find((row) => row.side === input.side);
    if (!fleet) return [];
    const nameOf = (id: string) => planetById(input.state, id)?.name ?? id;
    const out: HullVoteBadge[] = [];
    for (const ship of fleet.ships) {
      if (!ship.planetId || ship.destroyed) continue;
      const votes = this.previewVotes(ship, input.viewerName, input.current, input.pending);
      const holdsMove = ship.order?.kind === "move";
      if (ship.id === input.focusId) {
        const order = input.focusOrder;
        out.push({
          fleetId: ship.id,
          yours: votes.myVote != null,
          holdsMove,
          yourTarget: votes.myVote,
          compact: false,
          rows: FleetPlan.instance.build({
            fleetId: ship.id,
            order,
            votes: voteCounts(votes),
            voters: input.voters,
            nameOf,
          }),
        });
        continue;
      }
      const lead = this.leading(voteCounts(votes), nameOf);
      if (!lead && !holdsMove) continue;
      const rows: FleetPlanRow[] = [];
      if (lead) {
        rows.push({
          id: `vote:${ship.id}:${lead.key}`,
          kind: "move",
          label: lead.label,
          count: lead.count,
          voters: lead.count,
          lead: false,
        });
      }
      if (votes.myVote && votes.myVote !== lead?.key) {
        rows.push({
          id: `you:${ship.id}:${votes.myVote}`,
          kind: "move",
          label: `You · ${this.targetLabel(votes.myVote, nameOf)}`,
          count: null,
          voters: input.voters,
          lead: false,
        });
      }
      if (rows.length === 0) continue;
      out.push({
        fleetId: ship.id,
        rows,
        yours: votes.myVote != null,
        holdsMove,
        yourTarget: votes.myVote,
        compact: true,
      });
    }
    return out;
  }

  /** Hold plus neighbors, with occupied worlds disabled. */
  destinationRows(
    state: GalaxyViewState,
    side: Side,
    ship: FleetShipView,
    viewerName: string,
    current: MyFleetVote | null,
    pending: MyFleetVote | null,
  ): DestinationVoteRow[] {
    if (!ship.planetId) return [];
    const votes = this.previewVotes(ship, viewerName, current, pending);
    const counts = voteCounts(votes);
    const nameOf = (id: string) => planetById(state, id)?.name ?? id;
    const keys = neighborsOf(state, ship.planetId);
    return keys
      .map((planetId) => {
        const occupied = FleetInteraction.instance.arrivalBlocked(state, side, planetId);
        return {
          key: planetId,
          label: nameOf(planetId),
          votes: counts[planetId] ?? 0,
          yours: votes.myVote === planetId,
          blocked: occupied ? OCCUPIED_PLANET : null,
        };
      })
      .sort((a, b) => b.votes - a.votes || a.label.localeCompare(b.label));
  }

  /** The viewer's one vote, as ship planet and destination. */
  mineLabel(
    state: GalaxyViewState,
    side: Side,
    current: MyFleetVote | null,
    pending: MyFleetVote | null,
  ): string | null {
    const vote = pending ?? current;
    if (!vote) return null;
    const ship = state.fleets
      .find((fleet) => fleet.side === side)
      ?.ships.find((row) => row.id === vote.fleetId);
    if (!ship?.planetId) return null;
    const nameOf = (id: string) => planetById(state, id)?.name ?? id;
    return `${nameOf(ship.planetId)} → ${this.targetLabel(vote.target, nameOf)}`;
  }

  /** The ship that already has this turn's move or hold. */
  moverLabel(state: GalaxyViewState, side: Side): string | null {
    const ship = state.fleets
      .find((fleet) => fleet.side === side)
      ?.ships.find(
        (row) =>
          row.planetId &&
          !row.destroyed &&
          row.order?.kind === "move",
      );
    if (!ship?.planetId || !ship.order) return null;
    const nameOf = (id: string) => planetById(state, id)?.name ?? id;
    return `${nameOf(ship.planetId)} → ${nameOf(ship.order.to)}`;
  }

  /** Neighbors that already hold a ship, so the map can mark them blocked. */
  blockedDestinations(
    state: GalaxyViewState,
    side: Side,
    from: string | null,
  ): { planetId: string; reason: string }[] {
    if (!from) return [];
    return FleetInteraction.instance
      .legalTargetIds(state, from)
      .filter((id) => id !== from && FleetInteraction.instance.arrivalBlocked(state, side, id))
      .map((planetId) => ({ planetId, reason: OCCUPIED_PLANET }));
  }

  /** Highest tally on a ship. Ties break by target id. */
  private leading(
    counts: Record<string, number>,
    nameOf: (id: string) => string,
  ): { key: string; count: number; label: string } | null {
    const top = Object.entries(counts)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (!top) return null;
    return { key: top[0], count: top[1], label: this.targetLabel(top[0], nameOf) };
  }

  /** Short destination name for a vote target. */
  private targetLabel(target: string, nameOf: (id: string) => string): string {
    return nameOf(target);
  }
}
