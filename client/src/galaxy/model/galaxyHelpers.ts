// Pure helpers over mapped galaxy view state (lanes, votes, destinations).
import type {
  DestinationChoice,
  FleetShipView,
  GalaxyViewState,
  RouteTier,
  ShipVotesView,
  Side,
} from "./types.js";

/** Planets one lane away from a world. */
export function neighborsOf(state: GalaxyViewState, planetId: string): string[] {
  const ids: string[] = [];
  for (const [a, b] of state.lanes) {
    if (a === planetId) ids.push(b);
    else if (b === planetId) ids.push(a);
  }
  return ids;
}

/**
 * Owner each site counts as for lane territory. Planets give their own owner. A run of
 * linked waypoints takes the owner shared by every planet it touches (at least two); else null.
 */
export function territoryOwners(state: GalaxyViewState): Map<string, Side | null> {
  const byId = new Map(state.planets.map((planet) => [planet.id, planet]));
  const owners = new Map<string, Side | null>();
  for (const planet of state.planets) {
    if (planet.capturable) owners.set(planet.id, planet.owner);
  }
  for (const start of state.planets) {
    if (owners.has(start.id)) continue;
    const run = waypointRun(state, byId, start.id);
    const shared = sharedOwner([...run.planets].map((id) => byId.get(id)?.owner ?? null));
    for (const id of run.waypoints) owners.set(id, shared);
  }
  return owners;
}

// Waypoints linked to a start waypoint, and the planets that run touches.
function waypointRun(
  state: GalaxyViewState,
  byId: ReadonlyMap<string, GalaxyViewState["planets"][number]>,
  startId: string,
): { waypoints: Set<string>; planets: Set<string> } {
  const waypoints = new Set([startId]);
  const planets = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    for (const next of neighborsOf(state, queue.pop()!)) {
      const site = byId.get(next);
      if (!site) continue;
      if (site.capturable) planets.add(next);
      else if (!waypoints.has(next)) {
        waypoints.add(next);
        queue.push(next);
      }
    }
  }
  return { waypoints, planets };
}

// The one owner all of at least two planets share, or null.
function sharedOwner(owners: (Side | null)[]): Side | null {
  if (owners.length < 2) return null;
  const first = owners[0];
  return owners.every((owner) => owner === first) ? first : null;
}

/** Looks up a planet row by id. */
export function planetById(
  state: GalaxyViewState,
  id: string,
): GalaxyViewState["planets"][number] | undefined {
  return state.planets.find((p) => p.id === id);
}

/** Counts advisory destinations on one ship, including "hold". */
export function voteCounts(votes: ShipVotesView): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const voter of votes.voters) {
    counts[voter.target] = (counts[voter.target] ?? 0) + 1;
  }
  return counts;
}

/** Legal destinations from one ship, with order, lean, and open tiers. */
export function destinationChoices(
  state: GalaxyViewState,
  ship: FleetShipView,
  myVote: string | null = ship.votes.myVote,
  counts: Record<string, number> = voteCounts(ship.votes),
): DestinationChoice[] {
  const order = ship.order?.kind === "move" ? ship.order.to : null;
  const rows = neighborsOf(state, ship.planetId ?? "").map((planetId) => ({
    planetId,
    votes: counts[planetId] ?? 0,
    yours: myVote === planetId,
    tier: "open" as RouteTier,
  }));
  const lean = rows
    .filter((row) => row.planetId !== order && row.votes > 0)
    .sort((a, b) => b.votes - a.votes || a.planetId.localeCompare(b.planetId))[0];
  return rows.map((row) => ({
    ...row,
    tier:
      row.planetId === order
        ? "order"
        : row.planetId === lean?.planetId
          ? "lean"
          : "open",
  }));
}

/** Top three vote summary cards for the HUD strip. */
export function voteCards(choices: DestinationChoice[]): DestinationChoice[] {
  const order = choices.find((choice) => choice.tier === "order");
  const lean = choices.find((choice) => choice.tier === "lean");
  const also = choices
    .filter((choice) => choice.tier === "open" && choice.votes > 0)
    .sort((a, b) => b.votes - a.votes)[0];
  return [order, lean, also].filter((choice): choice is DestinationChoice =>
    Boolean(choice),
  );
}
