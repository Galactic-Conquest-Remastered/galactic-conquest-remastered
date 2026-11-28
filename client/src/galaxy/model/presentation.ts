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
    hex: "#DC5F13",
    labelHex: "#f47d34",
    hexFill: "#2d1304",
  },
  "first-order": {
    hex: "#7F112E",
    labelHex: "#d63b64",
    hexFill: "#7F112E",
  },
};

/** Returns the faction palette for `factionId` or falls back to the slot palette. */
export function factionPalette(
  side: Side,
  factionId?: string | null,
): FactionPalette {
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
