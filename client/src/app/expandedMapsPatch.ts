// Settings patch that turns cross-era battles on or off; off needs a same-era matchup, so a cross-era one moves to a same-era preset.
import { ShippedCatalog, type ClassicMatchupPreset } from "./ShippedCatalog.js";

export type ExpandedMapsPatch = { expandedMaps: boolean; factions?: { a: string; b: string } };

/** The patch for `on`; turning cross-era battles off with a cross-era matchup also picks the same-era preset that keeps one of its factions. */
export function expandedMapsPatch(factions: { a: string; b: string }, on: boolean): ExpandedMapsPatch {
  const catalog = ShippedCatalog.instance;
  if (on || catalog.findPresetForPair(factions.a, factions.b)?.sameEra) return { expandedMaps: on };
  const sameEra = catalog.listMatchupPresets().filter((preset) => preset.sameEra);
  const holds = (preset: ClassicMatchupPreset, id: string) => preset.factions.a.id === id || preset.factions.b.id === id;
  const next =
    sameEra.find((preset) => holds(preset, factions.a)) ?? sameEra.find((preset) => holds(preset, factions.b)) ?? sameEra[0];
  if (!next) return { expandedMaps: false };
  const pair = { a: next.factions.a.id, b: next.factions.b.id };
  // Keep the kept faction on the side it was on, so seated players do not swap factions.
  const swap = pair.b === factions.a || pair.a === factions.b;
  return { expandedMaps: false, factions: swap ? { a: pair.b, b: pair.a } : pair };
}
