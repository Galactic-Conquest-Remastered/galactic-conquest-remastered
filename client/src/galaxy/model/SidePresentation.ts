// Maps conquest side slots to display names, colors, and BF2 visual skins.
import type { Side } from "../../net/wire/primitives.js";
import { factionPalette, SIDE_SLOT_COLORS, type SideVisualSkin } from "./presentation.js";

/** Anything carrying the two faction cards (a view or a mapped view). */
export type FactionSource = { factions: Record<Side, { id: string; name: string }> };

export type SideDisplay = {
  side: Side;
  factionId: string;
  name: string;
  hex: string;
  labelHex: string;
  hexFill: string;
  skin: SideVisualSkin;
};

/** Resolves slot-based colors and faction names from the view's faction cards. */
export class SidePresentation {
  private static _instance: SidePresentation | undefined;

  private constructor() {}

  /** Shared side presentation helper. */
  static get instance(): SidePresentation {
    SidePresentation._instance ??= new SidePresentation();
    return SidePresentation._instance;
  }

  /** Builds display metadata for one side slot. */
  display(source: FactionSource, side: Side): SideDisplay {
    const faction = source.factions[side];
    const opponent = source.factions[side === "a" ? "b" : "a"];
    const palette = factionPalette(side, faction.id, opponent.id);
    return {
      side,
      factionId: faction.id,
      name: faction.name,
      hex: palette.hex,
      labelHex: palette.labelHex,
      hexFill: palette.hexFill,
      skin: SIDE_SLOT_COLORS[side].skin,
    };
  }

  /** Default fleet label for a side slot. */
  fleetLabel(source: FactionSource, side: Side): string {
    return `${this.display(source, side).name} Fleet`;
  }

  /** BF2 CSS skin key for a slot (not the faction id). */
  visualSkin(side: Side): SideVisualSkin {
    return SIDE_SLOT_COLORS[side].skin;
  }
}
