// Fleet pick / move legality over GalaxyViewState (no network calls).
import { Maybe } from "true-myth";
import type { LocalPlayerView } from "../../net/ConquestSessionStore.js";
import { neighborsOf, planetById } from "../model/galaxyHelpers.js";
import type {
  FleetShipView,
  GalaxyFleetView,
  GalaxyPlanetView,
  GalaxyViewState,
  Lane,
  MyFleetVote,
  Side,
} from "../model/types.js";

export type SceneInteractionMode = "readonly" | "idle" | "fleet_pick" | "fleet_target";
export type PickOutcome = "select_fleet" | "destination" | "select_planet" | "ignore";

/** Decides legal fleet targets and commander vs advisory moves. */
export class FleetInteraction {
  private static _instance: FleetInteraction | undefined;

  private constructor() {}

  /** Shared fleet interaction rules for the 3D map. */
  static get instance(): FleetInteraction {
    FleetInteraction._instance ??= new FleetInteraction();
    return FleetInteraction._instance;
  }

  /** Observers and non-planning phases cannot issue fleet input. */
  canIssueFleetMoves(
    state: GalaxyViewState,
    local: LocalPlayerView | undefined,
    fleetId?: string,
  ): boolean {
    if (!local || local.role === "observer" || !local.side) return false;
    if (state.phase !== "planning") return false;
    const fleet = this.viewerFleet(state, local.side);
    if (!fleet || fleet.done) return false;
    if (fleetId) return this.ship(state, local.side, fleetId).mapOr(false, this.shipCanAct);
    return fleet.ships.some(this.shipCanAct);
  }

  /** True when this ship may take the side's one move or hold this turn. */
  canSetMoveOrHold(
    state: GalaxyViewState,
    side: Side,
    fleetId: string,
  ): boolean {
    const fleet = this.viewerFleet(state, side);
    if (!fleet || fleet.done || state.phase !== "planning") return false;
    const ship = this.ship(state, side, fleetId);
    if (ship.isNothing || !this.shipCanAct(ship.value)) return false;
    return !this.otherShipHasMoveOrHold(fleet, fleetId);
  }

  /** Living ship that still has a world to act from. */
  private shipCanAct(ship: FleetShipView): boolean {
    return ship.planetId != null && !ship.destroyed;
  }

  /** True when a different ship already has this turn's move or hold. */
  private otherShipHasMoveOrHold(fleet: GalaxyFleetView, fleetId: string): boolean {
    return fleet.ships.some((ship) => {
      if (ship.id === fleetId) return false;
      return ship.order?.kind === "move";
    });
  }

  /** Viewer-side fleet row, if any. */
  viewerFleet(state: GalaxyViewState, side: Side): GalaxyFleetView | undefined {
    return state.fleets.find((f) => f.side === side);
  }

  /** One ship on a side, or nothing. */
  ship(state: GalaxyViewState, side: Side, fleetId: string): Maybe<FleetShipView> {
    const found = this.viewerFleet(state, side)?.ships.find((row) => row.id === fleetId);
    return found ? Maybe.just(found) : Maybe.nothing();
  }

  /** Living own ships already at the planet, in list order. */
  shipsAt(state: GalaxyViewState, side: Side, planetId: string): FleetShipView[] {
    const fleet = this.viewerFleet(state, side);
    if (!fleet) return [];
    return fleet.ships.filter((row) => row.planetId === planetId && !row.destroyed);
  }

  /** First living ship of this side already at the planet. */
  shipAt(state: GalaxyViewState, side: Side, planetId: string): Maybe<FleetShipView> {
    const found = this.shipsAt(state, side, planetId)[0];
    return found ? Maybe.just(found) : Maybe.nothing();
  }

  /** Next own ship at a planet. A missing current id selects the first. */
  cycleShip(ships: readonly FleetShipView[], currentId: string | null): FleetShipView | null {
    if (ships.length === 0) return null;
    if (!currentId) return ships[0]!;
    const index = ships.findIndex((row) => row.id === currentId);
    if (index < 0) return ships[0]!;
    return ships[(index + 1) % ships.length]!;
  }

  /** Living ships that already have a move order. */
  moveOrders(
    state: GalaxyViewState,
  ): { fleetId: string; side: Side; from: string; to: string }[] {
    const rows: { fleetId: string; side: Side; from: string; to: string }[] = [];
    for (const fleet of state.fleets) {
      for (const ship of fleet.ships) {
        if (ship.destroyed || !ship.planetId || ship.order?.kind !== "move") continue;
        rows.push({ fleetId: ship.id, side: fleet.side, from: ship.planetId, to: ship.order.to });
      }
    }
    return rows;
  }

  /** Selected ship, else the ship that holds this turn's move, else the first ship on a world. */
  focusShip(
    state: GalaxyViewState,
    side: Side,
    fleetId: string | null,
  ): Maybe<FleetShipView> {
    if (fleetId) {
      const picked = this.ship(state, side, fleetId);
      if (picked.isJust && this.shipCanAct(picked.value)) return picked;
    }
    const fleet = this.viewerFleet(state, side);
    if (!fleet) return Maybe.nothing();
    const ordered = fleet.ships.find(
      (row) =>
        this.shipCanAct(row) &&
        row.order?.kind === "move",
    );
    if (ordered) return Maybe.just(ordered);
    const any = fleet.ships.find((row) => this.shipCanAct(row));
    return any ? Maybe.just(any) : Maybe.nothing();
  }

  /** True when this cast would replace a different vote the player already holds. */
  voteReplaces(current: MyFleetVote | null, next: MyFleetVote): boolean {
    if (!current) return false;
    return current.fleetId !== next.fleetId || current.target !== next.target;
  }

  /** Why a commander move or hold is illegal, or null when it is allowed. */
  orderBlockReason(
    state: GalaxyViewState,
    side: Side,
    fleetId: string,
    to: string,
  ): string | null {
    const ship = this.ship(state, side, fleetId);
    if (ship.isNothing || !ship.value.planetId) return "That fleet cannot move.";
    if (!this.canSetMoveOrHold(state, side, fleetId)) {
      return "Only one fleet can move per turn";
    }
    const from = ship.value.planetId;
    if (to === from || !neighborsOf(state, from).includes(to)) {
      return "Fleets jump one lane per turn.";
    }
    if (this.arrivalBlocked(state, side, to)) {
      return "A fleet already occupies that planet.";
    }
    return null;
  }

  /** True when a friendly hull is there, or a non-enemy world is already occupied. */
  arrivalBlocked(state: GalaxyViewState, side: Side, planetId: string): boolean {
    if (this.shipsAt(state, side, planetId).length > 0) return true;
    const planet = planetById(state, planetId);
    if (planet && planet.owner != null && planet.owner !== side) return false;
    return this.planetOccupied(state, planetId);
  }

  /** True when any hull already sits on the planet. */
  planetOccupied(state: GalaxyViewState, planetId: string): boolean {
    return state.fleets.some((fleet) =>
      fleet.ships.some((ship) => ship.planetId === planetId),
    );
  }

  /** Legal adjacent destinations plus holding at the current planet. */
  legalTargetIds(state: GalaxyViewState, fleetPlanetId: string): string[] {
    return neighborsOf(state, fleetPlanetId);
  }

  /** Whether a planet id is a legal fleet order/vote target from fleetFrom. */
  isLegalTarget(
    state: GalaxyViewState,
    fleetFrom: string | null,
    planetId: string,
  ): boolean {
    if (!fleetFrom) return false;
    return this.legalTargetIds(state, fleetFrom).includes(planetId);
  }

  /** Planet hosts the viewer's fleet (select fleet mode). */
  isViewerFleetAt(
    state: GalaxyViewState,
    side: Side | null,
    planetId: string,
  ): boolean {
    if (!side) return false;
    return this.shipAt(state, side, planetId).isJust;
  }

  /** UI mode for planet picking highlights. */
  interactionMode(
    state: GalaxyViewState,
    local: LocalPlayerView | undefined,
    fleetFrom: string | null,
  ): SceneInteractionMode {
    if (!this.canIssueFleetMoves(state, local)) return "readonly";
    if (!fleetFrom) return "idle";
    return "fleet_target";
  }

  /** Shortest lane route between two planets (inclusive), or null when unreachable. */
  shortestPath(
    state: GalaxyViewState,
    from: string,
    to: string,
  ): string[] | null {
    if (from === to) return [from];
    const prev = new Map<string, string>([[from, from]]);
    const queue = [from];
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i]!;
      for (const next of neighborsOf(state, at)) {
        if (prev.has(next)) continue;
        prev.set(next, at);
        if (next === to) {
          const path = [to];
          for (let p = at; p !== from; p = prev.get(p)!) path.unshift(p);
          path.unshift(from);
          return path;
        }
        queue.push(next);
      }
    }
    return null;
  }

  /** Consecutive lane pairs along a planet path. */
  pathLanes(path: readonly string[]): Lane[] {
    const lanes: Lane[] = [];
    for (let i = 1; i < path.length; i++) lanes.push([path[i - 1]!, path[i]!]);
    return lanes;
  }

  /** Single-lane path from a fleet to an adjacent target; empty for hold or non-adjacent targets. */
  hopLanes(state: GalaxyViewState, from: string, to: string | null): Lane[] {
    if (!to || to === from) return [];
    return neighborsOf(state, from).includes(to) ? [[from, to]] : [];
  }

  /** What the viewer has ordered: a planet id or null while still needing orders. */
  plannedTarget(plan: {
    isCommander: boolean;
    commanderOrder: string | null;
    commanderHeld?: boolean;
    myVote: string | null;
  }): string | null {
    if (plan.isCommander) return plan.commanderOrder;
    return plan.myVote;
  }

  /** Decides what a left-click on a planet does. Enemy ships do not block the card. */
  pickOutcome(
    state: GalaxyViewState,
    side: Side | null,
    ctx: { moveMode: boolean; fleetFrom: string | null },
    planetId: string,
  ): PickOutcome {
    if (ctx.moveMode && ctx.fleetFrom) {
      return planetId === ctx.fleetFrom ? "ignore" : "destination";
    }
    if (this.isViewerFleetAt(state, side, planetId)) return "select_fleet";
    return "select_planet";
  }

  /** Planet that should show the Move button, if any. */
  moveButtonPlanet(
    fleetFrom: string | null,
    moveMode: boolean,
    canIssue: boolean,
  ): string | null {
    return canIssue && fleetFrom && !moveMode ? fleetFrom : null;
  }

  /** Resolves a planet row for scene markers. */
  planet(state: GalaxyViewState, id: string): GalaxyPlanetView | undefined {
    return planetById(state, id);
  }
}
