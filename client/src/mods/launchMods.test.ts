// Tests conditional bundled EraLock mod inclusion in launchModList.
import { describe, expect, it } from "vitest";
import { BundledEraLockCatalog } from "@shared/mods/bundledEraLocks.js";
import { launchModList, playerLaunchMods } from "./launchMods.js";

describe("launchModList", () => {
  it("keeps Nexus mods clean and appends the active EraLock mod when expanded maps are enabled", () => {
    const nexusMods = [
      { name: "BetterUI", version: "1.0.0", nexusModId: 100, nexusFileId: 200 },
    ];
    const withOt = launchModList(
      nexusMods,
      { a: "galactic-empire", b: "rebel-alliance" },
      true,
    );
    expect(withOt).toHaveLength(2);
    expect(withOt[0]).toEqual({ name: "BetterUI", version: "1.0.0" });
    expect(BundledEraLockCatalog.instance.isBundledIdentity(withOt[1]!)).toBe(true);
    expect(withOt[1]?.name).toBe("EraLock_OT");
  });

  it("appends the active cross-era EraLock mod for cross-era matchups when expanded maps are enabled", () => {
    const nexusMods = [
      { name: "BetterUI", version: "1.0.0", nexusModId: 100, nexusFileId: 200 },
    ];
    const mixed = launchModList(
      nexusMods,
      { a: "galactic-empire", b: "separatist-alliance" },
      true,
    );
    expect(mixed).toHaveLength(2);
    expect(mixed[0]).toEqual({ name: "BetterUI", version: "1.0.0" });
    expect(BundledEraLockCatalog.instance.isBundledIdentity(mixed[1]!)).toBe(true);
    expect(mixed[1]?.name).toBe("EraLock_Empire_CIS");
  });

  it("omits EraLock mods by default when expanded maps are off", () => {
    const nexusMods = [
      { name: "BetterUI", version: "1.0.0", nexusModId: 100, nexusFileId: 200 },
    ];
    const withoutExpanded = launchModList(nexusMods, {
      a: "galactic-empire",
      b: "rebel-alliance",
    });
    expect(withoutExpanded).toEqual([{ name: "BetterUI", version: "1.0.0" }]);
  });

  it("does not append any EraLock mod when faction has no bundled mod", () => {
    const nexusMods = [
      { name: "BetterUI", version: "1.0.0", nexusModId: 100, nexusFileId: 200 },
    ];
    const unbundled = launchModList(nexusMods, {
      a: "custom-syndicate",
      b: "first-order",
    });
    expect(unbundled).toEqual([{ name: "BetterUI", version: "1.0.0" }]);
  });
});

describe("playerLaunchMods", () => {
  const mod = (name: string) => ({ name, version: "1", nexusModId: 1, nexusFileId: 1 });
  const skin = (m: { name: string }) => m.name.startsWith("Skin");
  const names = (list: readonly { name: string }[]) => list.map((m) => m.name);

  it("loads only the synced list without a pick", () => {
    expect(names(playerLaunchMods([mod("IOI")], undefined, skin))).toEqual(["IOI"]);
  });

  it("keeps the host's collection order when the pick is the synced source", () => {
    const picked = { id: "p", name: "P", updatedAt: 0, mods: [mod("SkinA"), mod("IOI"), mod("Patch")] };
    expect(names(playerLaunchMods([mod("IOI"), mod("Patch")], picked, skin))).toEqual(["SkinA", "IOI", "Patch"]);
  });

  it("keeps the host collection's order with a singleplayer list that holds unlinked mods", () => {
    const pack = { name: "BF+", version: "1" };
    const picked = { id: "p", name: "P", updatedAt: 0, mods: [mod("SkinA"), pack, mod("IOI")] };
    expect(names(playerLaunchMods([pack, mod("IOI")], picked, skin, true))).toEqual(["SkinA", "BF+", "IOI"]);
  });

  it("adds only a joiner's cosmetic mods after the synced list", () => {
    const picked = { id: "p", name: "P", updatedAt: 0, mods: [mod("BF+"), mod("SkinA"), mod("IOI")] };
    expect(names(playerLaunchMods([mod("IOI")], picked, skin))).toEqual(["IOI", "SkinA"]);
  });
});
