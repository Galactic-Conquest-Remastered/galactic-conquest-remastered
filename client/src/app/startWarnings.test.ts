// Which prompts a campaign start raises for a lobby draft.
import { describe, expect, it } from "vitest";
import { SUPPORTED_IOI } from "../mods/catalog/supportedIoi.js";
import { startWarnings } from "./startWarnings.js";

// A mod row with only the fields the check reads.
const mod = (name: string, version = "1") => ({ name, version });
const ioi = mod(SUPPORTED_IOI.name, SUPPORTED_IOI.version);
const bfPlus = mod("PM - Battlefront+ V11");

describe("startWarnings", () => {
  it("warns when the shop is on and the collection has Battlefront+", () => {
    expect(startWarnings({ mods: [ioi, bfPlus], expandedMaps: false, shopEnabled: true })).toEqual([{ kind: "shop-bf-plus" }]);
  });

  it("stays quiet with the shop off or without Battlefront+", () => {
    expect(startWarnings({ mods: [ioi, bfPlus], expandedMaps: false, shopEnabled: false })).toEqual([]);
    expect(startWarnings({ mods: [ioi], expandedMaps: false, shopEnabled: true })).toEqual([]);
  });

  it("queues the shop warning after the missing IOI prompt", () => {
    expect(startWarnings({ mods: [bfPlus], expandedMaps: false, shopEnabled: true })).toEqual([
      { kind: "no-gameplay-mod" },
      { kind: "shop-bf-plus" },
    ]);
  });

  it("queues the shop warning after the IOI version prompt", () => {
    const old = mod(SUPPORTED_IOI.name, "6.0");
    expect(startWarnings({ mods: [old, bfPlus], expandedMaps: false, shopEnabled: true })).toEqual([
      { kind: "ioi-version", foundVersion: "6.0" },
      { kind: "shop-bf-plus" },
    ]);
  });

  it("shows only the blocking prompt when expanded maps lack IOI", () => {
    expect(startWarnings({ mods: [bfPlus], expandedMaps: true, shopEnabled: true })).toEqual([{ kind: "expanded-maps-ioi" }]);
  });
});
