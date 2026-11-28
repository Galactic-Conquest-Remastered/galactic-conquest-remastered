// Placement checks: sides flank opposite sides of a planet, same-side hulls stack, and hulls ride just above the midline.
import { describe, expect, it } from "vitest";
import { fixtureGalaxy } from "../model/testing/fixtureViews.js";
import { planetLift, visualRadius } from "../sceneShared.js";
import { PLUME_LENGTH, ShipLayout } from "./ShipLayout.js";
import { FleetMotion } from "./FleetMotion.js";

describe("ShipLayout focus distance", () => {
  const layout = ShipLayout.instance;
  // Layout radius 0.6 at planet scale 1: the standard world the focus distances were tuned on.
  const standard = layout.shipLength({ radius: 0.6 });

  it("keeps the tuned distance beside a standard world", () => {
    expect(layout.focusDistance(28, standard)).toBeCloseTo(28);
  });

  it("shrinks with the hull so a hull fills the same share of the screen in any galaxy", () => {
    // The large galaxy draws planets at planet scale 0.4, so its hulls are 0.4 times as long.
    const small = layout.shipLength({ radius: 0.6 * 0.4 });
    expect(layout.focusDistance(28, small)).toBeCloseTo(28 * 0.4);
    expect(layout.focusDistance(22, small) / small).toBeCloseTo(22 / standard);
    expect(layout.focusDistance(20, small) / small).toBeCloseTo(20 / standard);
  });

  it("grows with a bigger hull", () => {
    expect(layout.focusDistance(28, standard * 2)).toBeCloseTo(56);
  });
});

describe("ShipLayout", () => {
  /** Maps the dev planning match for side a. */
  function viewA() {
    return fixtureGalaxy();
  }

  it("puts side A left and side B right of the planet, outside its rim", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const a = ShipLayout.instance.offset(planet, 0, 1, "a");
    const b = ShipLayout.instance.offset(planet, 0, 1, "b");
    expect(a.x).toBeLessThan(-visualRadius(planet));
    expect(b.x).toBeGreaterThan(visualRadius(planet));
    expect(a.x).toBeCloseTo(-b.x);
    expect(a.z).toBe(0);
  });

  it("stacks same-side hulls along depth without crossing sides", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const first = ShipLayout.instance.offset(planet, 0, 2, "a");
    const second = ShipLayout.instance.offset(planet, 1, 2, "a");
    expect(first.x).toBe(second.x);
    expect(Math.abs(first.z - second.z)).toBeGreaterThan(ShipLayout.instance.shipLength(planet));
  });

  it("hovers just above the planet midline, not over its top", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const sample = ShipLayout.instance.sample(planet, 0, 1, "a");
    const hover = ShipLayout.instance.hover(planet, sample);
    const midline = sample.y + planetLift(planet);
    expect(hover.y).toBeGreaterThan(midline);
    expect(hover.y).toBeLessThan(midline + visualRadius(planet) * 0.3);
  });

  it("numbers hulls within their own side so opposing hulls never share a slot count", async () => {
    const view = await viewA();
    const planetId = view.planets[0]!.id;
    const mine = view.fleets.find((row) => row.side === "a")!;
    const theirs = view.fleets.find((row) => row.side === "b")!;
    for (const ship of mine.ships) ship.planetId = planetId;
    for (const ship of theirs.ships) ship.planetId = planetId;
    const placed = ShipLayout.instance.place(view).filter((row) => row.planetId === planetId);
    for (const side of ["a", "b"] as const) {
      const rows = placed.filter((row) => row.side === side);
      expect(rows.every((row) => row.count === rows.length)).toBe(true);
      expect(new Set(rows.map((row) => row.slot)).size).toBe(rows.length);
    }
  });

  it("parks a departing hull on the rim facing a lane in front of the planet", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x, z: planet.z + 10 });
    expect(anchor.z).toBeGreaterThan(base.z);
    expect(anchor.x).toBeCloseTo(base.x, 6);
  });

  it("parks a departing hull far enough out that its engine plume ends outside the planet", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x + 3, z: planet.z + 10 });
    const length = ShipLayout.instance.shipLength(planet);
    const out = Math.hypot(anchor.x - base.x, anchor.z - base.z);
    expect(out - length * 0.5 - length * PLUME_LENGTH).toBeGreaterThan(visualRadius(planet));
  });

  it("parks a departing hull on its lane even when the lane leaves behind the planet", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x, z: planet.z - 10 });
    expect(anchor.x).toBeCloseTo(base.x, 6);
    expect(anchor.z).toBeLessThan(base.z - visualRadius(planet));
  });

  it("orbits around the front to a lane that leaves behind the planet on the far side", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const start = ShipLayout.instance.spot(planet, "a");
    // Side a parks on the left; the lane leaves behind and to the right (like Sullust -> Corellia on classic).
    const toward = { x: planet.x + 3, z: planet.z - 17 };
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", toward);
    // The anchor sits on the lane itself, not on a flank beside it.
    const lane = Math.atan2(toward.z - planet.z, toward.x - planet.x);
    expect(Math.atan2(anchor.z - base.z, anchor.x - base.x)).toBeCloseTo(lane, 6);
    const arc = ShipLayout.instance.rimArc(planet, start, anchor);
    // Left flank -> front -> right flank -> behind-right: well over a half turn, through the camera side.
    expect(arc.sweep).toBeGreaterThan(Math.PI);
    expect(ShipLayout.instance.rimPose(arc, 0.3).at.z).toBeGreaterThan(base.z);
    for (let s = 0; s <= 1; s += 0.05) {
      const { at } = ShipLayout.instance.rimPose(arc, s);
      expect(Math.hypot(at.x - base.x, at.z - base.z)).toBeGreaterThan(visualRadius(planet));
    }
  });

  it("takes the shorter way round when asked, even behind the planet", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const start = ShipLayout.instance.spot(planet, "a");
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x + 3, z: planet.z - 17 });
    const arc = ShipLayout.instance.rimArc(planet, start, anchor, "short");
    expect(arc.sweep).toBeLessThanOrEqual(Math.PI);
    const end = ShipLayout.instance.rimPose(arc, 1).at;
    expect(end.x).toBeCloseTo(anchor.x, 6);
    expect(end.z).toBeCloseTo(anchor.z, 6);
    for (let s = 0; s <= 1; s += 0.05) {
      const { at } = ShipLayout.instance.rimPose(arc, s);
      expect(Math.hypot(at.x - base.x, at.z - base.z)).toBeGreaterThan(visualRadius(planet));
    }
  });

  it("reaches a lane behind the planet on its own side the short way, without sweeping the front", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const start = ShipLayout.instance.spot(planet, "a");
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x - 10, z: planet.z - 6 });
    const arc = ShipLayout.instance.rimArc(planet, start, anchor);
    expect(arc.sweep).toBeLessThan(Math.PI / 2);
  });

  it("orbits nose-first around the camera side of the planet, never through it or behind it", async () => {
    const view = await viewA();
    const planet = view.planets[0]!;
    const base = FleetMotion.instance.sampleAt(planet);
    const start = ShipLayout.instance.spot(planet, "a");
    const anchor = ShipLayout.instance.laneAnchor(planet, "a", { x: planet.x + 10, z: planet.z + 1 });
    const arc = ShipLayout.instance.rimArc(planet, start, anchor);
    expect(arc.sweep).toBeGreaterThan(Math.PI / 2);
    // Leaving the left flank, the nose points toward the camera (+Z) and outward (-X), never at the planet.
    const yaw0 = ShipLayout.instance.rimPose(arc, 0).yaw!;
    expect(-Math.sin(yaw0)).toBeGreaterThan(0);
    expect(Math.cos(yaw0)).toBeLessThanOrEqual(1e-9);
    for (let s = 0; s <= 1; s += 0.05) {
      const { at } = ShipLayout.instance.rimPose(arc, s);
      expect(at.z).toBeGreaterThanOrEqual(base.z - 1e-9);
      expect(Math.hypot(at.x - base.x, at.z - base.z)).toBeGreaterThan(visualRadius(planet));
    }
    const end = ShipLayout.instance.rimPose(arc, 1).at;
    expect(end.x).toBeCloseTo(anchor.x, 6);
    expect(end.z).toBeCloseTo(anchor.z, 6);
  });

  it("omits destroyed ships and ships with no world", async () => {
    const view = await viewA();
    const fleet = view.fleets.find((row) => row.side === "a")!;
    const second = fleet.ships.find((ship) => ship.id === "2")!;
    second.destroyed = true;
    const gone = ShipLayout.instance.place(view).filter((row) => row.side === "a" && row.id === "2");
    expect(gone).toHaveLength(0);
    const lead = fleet.ships.find((ship) => ship.id === "1")!;
    lead.planetId = null;
    const none = ShipLayout.instance.place(view).filter((row) => row.side === "a");
    expect(none).toHaveLength(0);
  });
});
