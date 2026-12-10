// Saved galaxies never take a built-in id: identical copies are dropped or shared, edited ones become customs.
import { describe, expect, it } from "vitest";
import { GalaxySchemaFactory, type NormalizedGalaxyDefinition } from "@shared/galaxy/schema.js";
import large from "@content/test/galaxies/full-galaxy-large.galaxy.json";
import { asUserCopy, builtInIdOfCopy, isBuiltInCopyId, sameGalaxyContent } from "./galaxyCopies.js";

/** The Large test fixture (once a built-in), parsed the way the catalog parses it. */
function shippedLarge(): NormalizedGalaxyDefinition {
  const parsed = GalaxySchemaFactory.safeParseFile(large);
  if (!parsed.success) throw new Error("Large fixture does not parse");
  return parsed.data;
}

/** Large with one world moved, i.e. a user edit. */
function edited(def: NormalizedGalaxyDefinition): NormalizedGalaxyDefinition {
  const [first, ...rest] = def.planets;
  return { ...def, planets: [{ ...first!, layout: { ...first!.layout, x: first!.layout.x + 1 } }, ...rest] };
}

describe("asUserCopy", () => {
  const builtIn = shippedLarge();
  const builtIns = new Map([[builtIn.id, builtIn]]);

  it("keeps a galaxy whose id is not a built-in", () => {
    const custom = { ...edited(builtIn), id: "my-galaxy", name: "Mine" };
    expect(asUserCopy(custom, builtIns, [])).toBe(custom);
  });

  it("drops a copy that equals the built-in, even with another description", () => {
    expect(asUserCopy({ ...builtIn, description: "old text" }, builtIns, [])).toBeNull();
  });

  it("turns an edited built-in into the next free custom galaxy", () => {
    const copy = asUserCopy(edited(builtIn), builtIns, []);
    expect(copy?.id).toBe("full-galaxy-large-custom");
    expect(copy?.name).toBe("Large Custom");
    const other = { ...edited(edited(builtIn)) };
    const taken = [{ ...copy!, planets: copy!.planets }];
    expect(asUserCopy(other, builtIns, taken)?.id).toBe("full-galaxy-large-custom-2");
  });

  it("shares the id of an identical custom copy instead of adding a duplicate", () => {
    const first = asUserCopy(edited(builtIn), builtIns, [])!;
    expect(asUserCopy(edited(builtIn), builtIns, [first])?.id).toBe(first.id);
    expect(sameGalaxyContent(first, edited(builtIn))).toBe(true);
  });
});

describe("isBuiltInCopyId", () => {
  const builtIns = ["full-galaxy-large", "full-galaxy-small"];

  it("matches the ids asUserCopy gives a copy of a built-in", () => {
    expect(isBuiltInCopyId("full-galaxy-large-custom", builtIns)).toBe(true);
    expect(isBuiltInCopyId("full-galaxy-small-custom-2", builtIns)).toBe(true);
  });

  it("leaves other galaxies alone", () => {
    expect(isBuiltInCopyId("full-galaxy-large", builtIns)).toBe(false);
    expect(isBuiltInCopyId("my-galaxy", builtIns)).toBe(false);
    expect(isBuiltInCopyId("full-galaxy-large-custom-x", builtIns)).toBe(false);
    expect(isBuiltInCopyId("full-galaxy-large-customs", builtIns)).toBe(false);
  });
});

describe("builtInIdOfCopy", () => {
  const builtIns = ["full-galaxy-large", "full-galaxy-small"];

  it("names the built-in a copy was made from, and null for anything else", () => {
    expect(builtInIdOfCopy("full-galaxy-large-custom", builtIns)).toBe("full-galaxy-large");
    expect(builtInIdOfCopy("full-galaxy-small-custom-3", builtIns)).toBe("full-galaxy-small");
    expect(builtInIdOfCopy("my-galaxy", builtIns)).toBeNull();
    expect(builtInIdOfCopy("full-galaxy-large", builtIns)).toBeNull();
  });
});
