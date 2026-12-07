// Re-exports galaxy view types and helpers (live data via useGalaxyView).
export type {
  DestinationChoice,
  GalaxyFleetView as Fleet,
  GalaxyPlanetView as Planet,
  GalaxyViewState,
  GalaxyViewState as GalaxyState,
  Lane,
  PlanetLook,
  RouteTier,
  Side,
} from "./model/types.js";
export {
  destinationChoices,
  neighborsOf,
  planetById,
  territoryOwners,
  voteCards,
  voteCounts,
} from "./model/galaxyHelpers.js";
