// dropIndexAt maps a pointer Y to a load-order slot.
import { describe, expect, it } from "vitest";
import { dropIndexAt } from "./collectionOrder.js";

describe("dropIndexAt", () => {
  it("picks the first row above the first midpoint", () => {
    expect(dropIndexAt(10, [20, 40, 60])).toBe(0);
  });

  it("picks the slot after the last midpoint", () => {
    expect(dropIndexAt(80, [20, 40, 60])).toBe(2);
  });

  it("returns 0 for an empty list", () => {
    expect(dropIndexAt(50, [])).toBe(0);
  });
});
