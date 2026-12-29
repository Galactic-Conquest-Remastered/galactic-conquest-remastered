// Parks living ships on their planet's flank (side A left, side B right) and gives jumping hulls rim anchors on their lane.
import type { FleetShipOrderView, GalaxyPlanetView, GalaxyViewState, Side } from "../model/types.js";
import { siteHeight, visualRadius } from "../sceneShared.js";
import { FleetMotion, type FleetMotionSample } from "./FleetMotion.js";
import type { JumpEnd } from "./HyperspaceJump.js";

const SHIP_TO_DIAMETER = 1.1;
/** World radius of the standard world (layout radius 0.6 at planet scale 1) the camera focus distances were tuned on. */
const FOCUS_REF_RADIUS = 0.6;
/** Gap between neighboring hulls of one side, as a multiple of hull length (hulls stack along depth). */
const FAN_GAP = 1.15;
/** Clear space between the planet rim and the nearest hull end, as a fraction of the planet radius. */
const RIM_GAP = 0.12;
/** How far above the planet's midline the hulls hover, as a fraction of the planet radius. */
const MID_RISE = 0.12;
/** Space between an arriving hull's bow and the planet rim when it drops out of hyperspace, in hull lengths. */
const ARRIVAL_CLEAR = 0.5;
/** Engine plume length behind the stern, in hull lengths (EngineStreams draws it). */
export const PLUME_LENGTH = 0.7;

export type PlacedShip = {
  id: string;
  side: Side;
  planetId: string;
  /** Index in this side's instanced mesh. */
  index: number;
  /** Index among this side's living hulls on this planet. */
  slot: number;
  /** Number of this side's living hulls on this planet. */
  count: number;
  /** True for a ship waiting to respawn: drawn faded and not pickable. */
  waiting: boolean;
};

/** Orbit arc around a planet center: angles and radii at both ends, hover heights, and the swept angle. */
export type RimArc = {
  cx: number;
  cz: number;
  a0: number;
  a1: number;
  r0: number;
  r1: number;
  y0: number;
  y1: number;
  length: number;
  sweep: number;
  /** World distance along the path, counting the outward spiral. */
  travel: number;
};

/** Stable world positions for every living ship. */
export class ShipLayout {
  private static _instance: ShipLayout | undefined;

  private constructor() {}

  /** Shared ship placement for the map and the overlay. */
  static get instance(): ShipLayout {
    ShipLayout._instance ??= new ShipLayout();
    return ShipLayout._instance;
  }

  /** World length of a hull hovering beside this planet. */
  shipLength(planet: { radius: number }): number {
    return visualRadius(planet) * 2 * SHIP_TO_DIAMETER;
  }

  /**
   * Camera distance that shows a hull of `hullLength` as large on screen as `baseDist` shows the hull beside a
   * standard world, so focus zoom does not depend on how big a galaxy draws its planets.
   */
  focusDistance(baseDist: number, hullLength: number): number {
    return (baseDist * hullLength) / this.shipLength({ radius: FOCUS_REF_RADIUS });
  }

  /** Living ships and any waiting one, numbered within their own side on each planet so opposing sides never share a spot. */
  place(state: GalaxyViewState): PlacedShip[] {
    const rows: { id: string; side: Side; planetId: string; index: number; waiting: boolean }[] = [];
    for (const fleet of state.fleets) {
      const living = fleet.ships.filter((ship) => ship.planetId != null && !ship.destroyed);
      living.forEach((ship, index) => {
        rows.push({ id: ship.id, side: fleet.side, planetId: ship.planetId!, index, waiting: false });
      });
      const waiting = fleet.respawning;
      if (waiting?.planetId) {
        rows.push({ id: waiting.shipId, side: fleet.side, planetId: waiting.planetId, index: living.length, waiting: true });
      }
    }
    const byGroup = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = `${row.planetId}:${row.side}`;
      const list = byGroup.get(key) ?? [];
      list.push(row);
      byGroup.set(key, list);
    }
    const slotOf = new Map<string, { slot: number; count: number }>();
    for (const list of byGroup.values()) {
      const ordered = [...list].sort((a, b) => a.id.localeCompare(b.id));
      ordered.forEach((row, slot) => {
        slotOf.set(`${row.side}:${row.id}`, { slot, count: ordered.length });
      });
    }
    return rows.map((row) => {
      const fan = slotOf.get(`${row.side}:${row.id}`)!;
      return { ...row, slot: fan.slot, count: fan.count };
    });
  }

  /** -1 for the left (side A) and +1 for the right (side B) of a planet. */
  sideSign(side: Side): -1 | 1 {
    return side === "a" ? -1 : 1;
  }

  /** XZ offset from the planet center: out to the side's flank, with hulls stacked along depth. */
  offset(planet: { radius: number }, slot: number, count: number, side: Side): { x: number; z: number } {
    const radius = visualRadius(planet);
    const length = this.shipLength(planet);
    const x = this.sideSign(side) * (radius + length * 0.5 + radius * RIM_GAP);
    const z = count <= 1 ? 0 : (slot - (count - 1) / 2) * length * FAN_GAP;
    return { x, z };
  }

  /** World sample at a ship's spot beside a planet. */
  sample(planet: GalaxyPlanetView, slot: number, count: number, side: Side): FleetMotionSample {
    const base = FleetMotion.instance.sampleAt(planet);
    const off = this.offset(planet, slot, count, side);
    return { x: base.x + off.x, z: base.z + off.z, y: base.y };
  }

  /** Hull hover point just above the site's own midline at a layout sample, with the hull length there. */
  hover(planet: GalaxyPlanetView, sample: FleetMotionSample): JumpEnd {
    const length = this.shipLength(planet);
    return {
      x: sample.x,
      y: sample.y + siteHeight(planet) + visualRadius(planet) * MID_RISE,
      z: sample.z,
      length,
    };
  }

  /** Hover point for a lone hull of this side at its flank of the planet; used for departures, arrivals, and blasts. */
  spot(planet: GalaxyPlanetView, side: Side): JumpEnd {
    return this.hover(planet, this.sample(planet, 0, 1, side));
  }

  /** Unit XZ direction from a planet toward a lane's far end (the side's flank when the lane has no length). */
  laneDirection(planet: { x: number; z: number }, side: Side, toward: { x: number; z: number }): { x: number; z: number } {
    const dx = toward.x - planet.x;
    const dz = toward.z - planet.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return { x: this.sideSign(side), z: 0 };
    return { x: dx / len, z: dz / len };
  }

  /**
   * Hover point facing a lane: where a departing hull orbits to before it turns onto that lane.
   * When the stern faces the planet there, the point moves out so the engine plume ends at the rim instead of inside it.
   */
  laneAnchor(planet: GalaxyPlanetView, side: Side, toward: { x: number; z: number }): JumpEnd {
    const dir = this.laneDirection(planet, side, toward);
    const radius = visualRadius(planet);
    const length = this.shipLength(planet);
    const dx = toward.x - planet.x;
    const dz = toward.z - planet.z;
    const span = Math.hypot(dx, dz) || 1;
    // The hull faces the lane, so its plume runs back along -lane; only the part aimed at the planet needs room.
    const sternIn = Math.max(0, (dir.x * dx + dir.z * dz) / span);
    const reach = radius + length * 0.5 + radius * RIM_GAP + length * PLUME_LENGTH * sternIn;
    const base = FleetMotion.instance.sampleAt(planet);
    return this.hover(planet, { x: base.x + dir.x * reach, y: base.y, z: base.z + dir.z * reach });
  }

  /**
   * Hover point on the lane where an arriving hull drops out of hyperspace, bow toward the planet, with clear space
   * between bow and rim so it never looks like it rams the planet. It then turns and orbits in to its parking spot.
   */
  arrivalAnchor(planet: GalaxyPlanetView, side: Side, from: { x: number; z: number }): JumpEnd {
    const dir = this.laneDirection(planet, side, from);
    const radius = visualRadius(planet);
    const length = this.shipLength(planet);
    const reach = radius + length * 0.5 + length * ARRIVAL_CLEAR;
    const base = FleetMotion.instance.sampleAt(planet);
    return this.hover(planet, { x: base.x + dir.x * reach, y: base.y, z: base.z + dir.z * reach });
  }

  /**
   * Arc around a planet from one hover point to another. "front" sweeps through the camera side: it may end behind the
   * planet (a lane leaving backward) but never crosses the point straight behind it on the way. "short" takes the
   * smaller way round, behind the planet if that is shorter.
   */
  rimArc(planet: GalaxyPlanetView, from: JumpEnd, to: JumpEnd, way: "front" | "short" = "front"): RimArc {
    const base = FleetMotion.instance.sampleAt(planet);
    // Angles live in (-PI/2, 3PI/2]: the cut is straight behind the planet (camera looks along -Z), so a straight
    // angle blend between any two points goes around the front. An end exactly behind picks the start's side.
    const back = -Math.PI / 2;
    const wrap = (angle: number) => {
      let a = angle;
      while (a <= back) a += Math.PI * 2;
      while (a > back + Math.PI * 2) a -= Math.PI * 2;
      return a;
    };
    const a0 = wrap(Math.atan2(from.z - base.z, from.x - base.x));
    let a1 = wrap(Math.atan2(to.z - base.z, to.x - base.x));
    if (Math.abs(a1 - (back + Math.PI * 2)) < 1e-9 && a0 < Math.PI / 2) a1 = back;
    if (way === "short") {
      if (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
      else if (a0 - a1 > Math.PI) a1 += Math.PI * 2;
    }
    const r0 = Math.hypot(from.x - base.x, from.z - base.z);
    const r1 = Math.hypot(to.x - base.x, to.z - base.z);
    const sweep = Math.abs(a1 - a0);
    return {
      cx: base.x,
      cz: base.z,
      a0,
      a1,
      r0,
      r1,
      y0: from.y,
      y1: to.y,
      length: to.length,
      sweep,
      travel: Math.hypot(sweep * (r0 + r1) * 0.5, r1 - r0),
    };
  }

  /** Point and nose-forward heading at progress s along a rim arc; heading is null when the arc goes nowhere. */
  rimPose(arc: RimArc, s: number): { at: JumpEnd; yaw: number | null } {
    const angle = arc.a0 + (arc.a1 - arc.a0) * s;
    const r = arc.r0 + (arc.r1 - arc.r0) * s;
    const at = {
      x: arc.cx + Math.cos(angle) * r,
      y: arc.y0 + (arc.y1 - arc.y0) * s,
      z: arc.cz + Math.sin(angle) * r,
      length: arc.length,
    };
    if (arc.travel < 1e-6) return { at, yaw: null };
    // Path derivative: the outward spiral (dr) plus the sweep around the planet (r * da).
    const da = arc.a1 - arc.a0;
    const dr = arc.r1 - arc.r0;
    const tx = Math.cos(angle) * dr - Math.sin(angle) * r * da;
    const tz = Math.sin(angle) * dr + Math.cos(angle) * r * da;
    // Same yaw convention as HyperspaceJump.yawToward: bow +X.
    return { at, yaw: Math.atan2(-tz, tx) };
  }

  /** Selection-ring anchor for one living ship, plus its hull center height and half length for screen tags. */
  anchor(
    state: GalaxyViewState,
    side: Side,
    fleetId: string,
  ): { x: number; y: number; z: number; radius: number; extent: number } | null {
    const row = this.place(state).find((ship) => ship.side === side && ship.id === fleetId);
    if (!row) return null;
    const planet = state.planets.find((site) => site.id === row.planetId);
    if (!planet) return null;
    const sample = this.sample(planet, row.slot, row.count, row.side);
    const hover = this.hover(planet, sample);
    return {
      x: sample.x,
      y: hover.y,
      z: sample.z,
      radius: this.shipLength(planet) * 0.62,
      extent: hover.length * 0.5,
    };
  }

  /** Short pin label for a fleet's order: the destination planet name. */
  pinText(order: FleetShipOrderView, nameOf: (planetId: string) => string): string {
    return nameOf(order.to);
  }
}
