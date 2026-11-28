// Vitest setup: swaps the UI sounds for silent fakes, since the real module fetches its clips from the
// page origin on import and tests have no server there.
import { vi } from "vitest";

vi.mock("./sounds", () => ({
  playUiSound: () => {},
  playHoverSound: () => {},
  playClickSound: () => {},
  playVictorySound: () => {},
  playDefeatSound: () => {},
  playConquerSound: () => {},
  playExplosionSound: () => {},
  playHyperspaceEnterSound: () => {},
  playHyperspaceExitSound: () => {},
  cancelHyperspaceEnterSound: () => {},
  startHyperspaceInside: () => {},
  stopHyperspaceInside: () => {},
}));
