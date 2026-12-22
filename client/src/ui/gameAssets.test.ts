// Checks that dev-server asset URLs name the file the way Vite reads them.
import { describe, expect, it } from "vitest";
import { gameAsset } from "./gameAssets";

describe("gameAsset on the dev server", () => {
  it("survives the dev server's decodeURI for faction folders and spaced names", () => {
    const path = "music/battle/rebel-alliance+galactic-empire/Vader's Theme (Short), part 2 & end.ogg";
    const url = gameAsset(path);
    expect(url).toContain("/rebel-alliance+galactic-empire/");
    expect(url).not.toContain(" ");
    expect(decodeURI(url)).toBe(`/game-assets/${path}`);
  });
});
