// Map-planet detail switch: baked recipes by default, cheap colored spheres on request.

/** True when the galaxy map uses unbaked placeholder globes. */
export const CHEAP_MAP_PLANETS = false;

// `?planets=full` restores baked recipes; `?planets=cheap` forces placeholders.
export function cheapMapPlanets(): boolean {
  if (typeof window === "undefined") return CHEAP_MAP_PLANETS;
  const value = new URLSearchParams(window.location.search).get("planets");
  if (value === "full") return false;
  if (value === "cheap") return true;
  return CHEAP_MAP_PLANETS;
}
