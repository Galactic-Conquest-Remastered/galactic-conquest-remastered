// Which prompts a campaign start raises for a lobby draft.
import { describe, expect, it } from "vitest";
import { SUPPORTED_IOI } from "../mods/catalog/supportedIoi.js";
import { startWarnings } from "./startWarnings.js";

// A mod row with only the fields the check reads.
const mod = (name: string, version = "1") => ({ name, version });
const ioi = mod(SUPPORTED_IOI.name, SUPPORTED_IOI.version);
const bfPlus = mod("PM - Battlefront+ V11");

describe("startWarnings", () => {
  it("tells a Battlefront+ host with the shop on that the shop goes off", () => {
    expect(startWarnings({ mods: [ioi, bfPlus], expandedMaps: false, shopEnabled: true })).toEqual([{ kind: "battlefront-plus-shop" }]);
  });

  it("starts a Battlefront+ campaign whose host already turned the shop off without a prompt", () => {
    expect(startWarnings({ mods: [ioi, bfPlus], expandedMaps: false, shopEnabled: false })).toEqual([]);
  });

  it("starts a campaign without Battlefront+ and the shop on without a prompt", () => {
    expect(startWarnings({ mods: [ioi], expandedMaps: false, shopEnabled: true })).toEqual([]);
  });

  it("asks for the gameplay mod when both IOI and Battlefront+ are missing", () => {
    expect(startWarnings({ mods: [mod("Battlefront Visuals")], expandedMaps: false, shopEnabled: false })).toEqual([{ kind: "no-gameplay-mod" }]);
  });

  it("starts a Battlefront+ campaign without IOI without a prompt", () => {
    expect(startWarnings({ mods: [bfPlus], expandedMaps: false, shopEnabled: false })).toEqual([]);
  });

  it("warns about another IOI version", () => {
    const old = mod(SUPPORTED_IOI.name, "6.0");
    expect(startWarnings({ mods: [old, bfPlus], expandedMaps: false, shopEnabled: false })).toEqual([{ kind: "ioi-version", foundVersion: "6.0" }]);
  });

  it("shows only the blocking prompt when cross-era battles lack IOI", () => {
    expect(startWarnings({ mods: [bfPlus], expandedMaps: true, shopEnabled: true })).toEqual([{ kind: "expanded-maps-ioi" }]);
  });
});
