// Pure presentation constants and per-faction palettes for the galaxy map and HUD.
import type { Side } from "../../net/wire/primitives.js";

/** Visual skin suffix for legacy BF2 CSS classes (`gx-side--rebel` etc.). */
export type SideVisualSkin = "rebel" | "empire";

export type FactionPalette = {
  hex: string;
  labelHex: string;
  hexFill: string;
};

export const SIDE_SLOT_COLORS: Record<
  Side,
  FactionPalette & { skin: SideVisualSkin }
> = {
  a: {
    hex: "#c62f1d",
    labelHex: "#ee5240",
    hexFill: "#2a0b07",
    skin: "rebel",
  },
  b: {
    hex: "#2fa84f",
    labelHex: "#58dc78",
    hexFill: "#072311",
    skin: "empire",
  },
};

export const FACTION_COLORS: Record<string, FactionPalette> = {
  "rebel-alliance": {
    hex: "#c62f1d",
    labelHex: "#ee5240",
    hexFill: "#2a0b07",
  },
  "galactic-empire": {
    hex: "#2fa84f",
    labelHex: "#58dc78",
    hexFill: "#072311",
  },
  "galactic-republic": {
    hex: "#c62f1d",
    labelHex: "#ee5240",
    hexFill: "#2a0b07",
  },
  "separatist-alliance": {
    hex: "#15155F",
    labelHex: "#5b6eff",
    hexFill: "#15155F",
  },
  resistance: {
    hex: "#F07316",
    labelHex: "#ff8f3a",
    hexFill: "#2d1304",
  },
  "first-order": {
    hex: "#6E0A2C",
    labelHex: "#d8205f",
    hexFill: "#6E0A2C",
  },
};

/** Override palette for the Republic vs First Order matchup so the two reds don't clash. */
const REPUBLIC_VS_FO_COLORS: Record<string, FactionPalette> = {
  "galactic-republic": {
    hex: "#2f7ee8",
    labelHex: "#62a8ff",
    hexFill: "#081c36",
  },
  "first-order": {
    hex: "#c62f1d",
    labelHex: "#ee5240",
    hexFill: "#2a0b07",
  },
};

/** True when the two sides are Galactic Republic vs First Order (in either order). */
export function isRepublicVsFirstOrder(
  factionId?: string | null,
  opponentFactionId?: string | null,
): boolean {
  return (
    (factionId === "galactic-republic" && opponentFactionId === "first-order") ||
    (factionId === "first-order" && opponentFactionId === "galactic-republic")
  );
}

/** Returns the faction palette for `factionId` (with matchup contrast override when Republic faces First Order). */
export function factionPalette(
  side: Side,
  factionId?: string | null,
  opponentFactionId?: string | null,
): FactionPalette {
  if (factionId && isRepublicVsFirstOrder(factionId, opponentFactionId)) {
    return REPUBLIC_VS_FO_COLORS[factionId];
  }
  if (factionId && FACTION_COLORS[factionId]) return FACTION_COLORS[factionId];
  return SIDE_SLOT_COLORS[side];
}

export const NEUTRAL_HEX = "#808a90";
export const AMBER_HEX = "#ffb90a";
export const LANE_HEX = "#dceeff";

/** Multiplier from layout JSON coordinates to map world units; sets how far apart planets sit. */
export const MAP_SPREAD = 2.2;

/** Default galactic-plane center for camera home (classic layout centroid). */
export const CAMERA_HOME = { x: 0, z: 8 };

/** Tier colors reused by tiered shop rows in the HUD. */
export const TIER_NEUTRAL_COLOR = "#d2dce2";
