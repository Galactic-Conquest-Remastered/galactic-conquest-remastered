// Hull models by faction id, with a per-side fallback for custom factions. To add a ship: put its glTF under client/public/ships and add one entry here.
// Engines are found by mesh, ancestor, or material name (enginePattern, default "engine"); models without named engines give a stern hint.
import type { Side } from "../galaxyData";
import type { ShipModelSpec } from "./ShipGltf";

const IMPERIAL_II: ShipModelSpec = { url: "/ships/imperial-ii/scene.gltf" };
// The YellowLight window dots read as yellow speckle at map scale, so they are left out.
const MC80_HOME_ONE: ShipModelSpec = { url: "/ships/mc80-home-one/scene.gltf", skipPattern: /YellowLight/ };
const RESURGENT: ShipModelSpec = { url: "/ships/resurgent/scene.gltf", enginePattern: /AHullEnginesMaterial/ };
const VENATOR: ShipModelSpec = { url: "/ships/venator/scene.gltf", enginePattern: /BLUETHRUSTER/ };
const PROVIDENCE: ShipModelSpec = { url: "/ships/providence/scene.gltf", stern: [0, 0, -1] };

const BY_FACTION: Record<string, ShipModelSpec> = {
  "galactic-empire": IMPERIAL_II,
  "first-order": RESURGENT,
  "galactic-republic": VENATOR,
  "separatist-alliance": PROVIDENCE,
  "rebel-alliance": MC80_HOME_ONE,
  resistance: MC80_HOME_ONE,
};

const BY_SIDE: Record<Side, ShipModelSpec> = {
  a: MC80_HOME_ONE,
  b: IMPERIAL_II,
};

/** Picks the capital-ship hull a faction flies on the galaxy map. */
export class ShipModelRegistry {
  private static _instance: ShipModelRegistry | undefined;

  private constructor() {}

  /** Shared registry. */
  static get instance(): ShipModelRegistry {
    ShipModelRegistry._instance ??= new ShipModelRegistry();
    return ShipModelRegistry._instance;
  }

  /** The faction's hull, or the side's default hull for a faction with no model of its own. */
  forFaction(side: Side, factionId: string | undefined): ShipModelSpec {
    return (factionId ? BY_FACTION[factionId] : undefined) ?? BY_SIDE[side];
  }
}
