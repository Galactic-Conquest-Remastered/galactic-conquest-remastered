// Tests for the pager window: first, current three, last.
import { describe, expect, it } from "vitest";
import { pageWindow } from "./NexusPager.js";

describe("pageWindow", () => {
  it("keeps page 1 on the first pages", () => {
    expect(pageWindow(1, 484)).toEqual([1, 2, 3, "gap", 484]);
    expect(pageWindow(2, 484)).toEqual([1, 2, 3, "gap", 484]);
    expect(pageWindow(3, 484)).toEqual([1, 2, 3, 4, "gap", 484]);
  });

  it("keeps page 1 then a gap then the current three when far in", () => {
    expect(pageWindow(7, 484)).toEqual([1, "gap", 6, 7, 8, "gap", 484]);
    expect(pageWindow(10, 484)).toEqual([1, "gap", 9, 10, 11, "gap", 484]);
  });

  it("keeps page 1 at the end", () => {
    expect(pageWindow(483, 484)).toEqual([1, "gap", 482, 483, 484]);
    expect(pageWindow(484, 484)).toEqual([1, "gap", 482, 483, 484]);
  });

  it("lists every page when there are seven or fewer", () => {
    expect(pageWindow(2, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
