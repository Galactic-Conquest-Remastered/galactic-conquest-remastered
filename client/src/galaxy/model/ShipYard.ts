// Planet eligibility for the commander's instant ship purchase.
import { Result } from "true-myth";
import type { GalaxyViewState, ShipBuildBlock } from "./types.js";

/** Why a planet cannot receive a new ship right now. */
const REASONS: Record<ShipBuildBlock, string> = {
  "not-owned": "Your side does not own this planet",
  "no-yard": "Ships are built only at shipyards",
  occupied: "A fleet is already on this planet",
  "pending-move": "A friendly fleet is already moving here",
  "at-max": "Your side is at its fleet limit",
  funds: "Not enough credits in team treasury",
};

/** Rules for buying a new ship on an owned, empty shipyard; a capital is not a shipyard. */
export class ShipYard {
  private static _instance: ShipYard | undefined;

  private constructor() {}

  /** Shared ship-yard rule helper. */
  static get instance(): ShipYard {
    ShipYard._instance ??= new ShipYard();
    return ShipYard._instance;
  }

  /** Ok(planetId) when the commander may buy and spawn a ship on this planet. */
  canBuyShipAt(
    state: GalaxyViewState,
    planetId: string,
  ): Result<string, ShipBuildBlock> {
    const side = state.viewerSide;
    const fleet = side ? state.fleets.find((row) => row.side === side) : undefined;
    if (!fleet || this.full(fleet)) {
      return Result.err("at-max");
    }
    const planet = state.planets.find((row) => row.id === planetId);
    if (!planet || !planet.capturable || planet.owner !== side) {
      return Result.err("not-owned");
    }
    if (!this.isYardSite(state, planet)) return Result.err("no-yard");
    if (this.occupied(state, planetId)) return Result.err("occupied");
    if (this.pendingMoveIn(state, planetId)) return Result.err("pending-move");
    if (state.treasury.credits < fleet.shipCost) {
      return Result.err("funds");
    }
    return Result.ok(planetId);
  }

  /** True when the planet is structurally valid for a ship even if funds are short. */
  isEligiblePlanet(
    state: GalaxyViewState,
    planetId: string,
  ): boolean {
    const side = state.viewerSide;
    const fleet = side ? state.fleets.find((row) => row.side === side) : undefined;
    if (!fleet || this.full(fleet)) return false;
    const planet = state.planets.find((row) => row.id === planetId);
    if (!planet || !planet.capturable || planet.owner !== side) return false;
    if (!this.isYardSite(state, planet)) return false;
    if (this.occupied(state, planetId)) return false;
    if (this.pendingMoveIn(state, planetId)) return false;
    return true;
  }

  /** Short reason text for a block code. */
  reasonLabel(block: ShipBuildBlock): string {
    return REASONS[block];
  }

  /** True at the ship cap; a ship waiting to respawn holds one of the places. */
  private full(fleet: GalaxyViewState["fleets"][number]): boolean {
    return fleet.ships.length + (fleet.respawning ? 1 : 0) >= fleet.maxShips;
  }

  /** True when the viewer's side may buy ships here: a shipyard that covers its faction, capital or not. */
  private isYardSite(state: GalaxyViewState, planet: GalaxyViewState["planets"][number]): boolean {
    const side = state.viewerSide;
    if (!side) return false;
    const faction = state.factions[side].id;
    return planet.bonuses.some((bonus) => bonus.type === "shipyard" && (!bonus.factions || bonus.factions.includes(faction)));
  }

  /** True when any hull already sits on the planet. */
  private occupied(state: GalaxyViewState, planetId: string): boolean {
    return state.fleets.some((fleet) =>
      fleet.ships.some((ship) => ship.planetId === planetId),
    );
  }

  /** True when a friendly ship already ordered a move onto the planet. */
  private pendingMoveIn(state: GalaxyViewState, planetId: string): boolean {
    const side = state.viewerSide;
    const fleet = side ? state.fleets.find((row) => row.side === side) : undefined;
    if (!fleet) return false;
    return fleet.ships.some(
      (ship) => ship.order?.kind === "move" && ship.order.to === planetId,
    );
  }
}
