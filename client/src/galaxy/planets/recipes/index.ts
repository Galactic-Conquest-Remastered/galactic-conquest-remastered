// Maps every map look to its baked planet recipe.
import type { PlanetLook } from "../../model/types.js";
import type { PlanetRecipe } from "../PlanetRecipe";
import { CITY } from "./city";
import { DESERT } from "./desert";
import { GAS } from "./gas";
import { ICE } from "./ice";
import { JUNGLE, NABOO } from "./naboo";
import { OCEAN } from "./ocean";
import { ROCK } from "./rock";
import { VOLCANIC } from "./volcanic";

const RECIPES: Record<PlanetLook, PlanetRecipe> = {
  forest: NABOO,
  jungle: JUNGLE,
  desert: DESERT,
  city: CITY,
  lava: VOLCANIC,
  ocean: OCEAN,
  ice: ICE,
  rock: ROCK,
  gas: GAS,
};

/** Every distinct recipe, for shader warm-up. */
export function allRecipes(): PlanetRecipe[] {
  return [...new Set(Object.values(RECIPES))];
}

/** Baked recipe for a look. */
export function recipeForLook(look: PlanetLook): PlanetRecipe {
  return RECIPES[look];
}
