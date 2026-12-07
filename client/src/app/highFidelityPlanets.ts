// Saved Video choice: whether the close-up map planet gets the sharp bake.
import { savedToggle } from "./savedToggle";

export const DEFAULT_HIGH_FIDELITY_PLANETS = true;

const setting = savedToggle("gc.highFidelityPlanets", DEFAULT_HIGH_FIDELITY_PLANETS);

// Current choice.
export const getHighFidelityPlanets = setting.get;

// Changes and saves the choice.
export const setHighFidelityPlanets = setting.set;

// Subscribes to changes; returns the unsubscribe.
export const subscribeHighFidelityPlanets = setting.subscribe;
