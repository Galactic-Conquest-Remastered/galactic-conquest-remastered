// Checks the EraLock catalog: only shipped rows load, each also refuses what IOI cannot run, and native maps use the IOI table alone.
import { describe, expect, it } from "vitest";
import { MapCatalog } from "../galaxy/mapCatalog.js";
import { BundledEraLockCatalog } from "./bundledEraLocks.js";
import { IoiSupport } from "./ioiSupport.js";

// Kyber ids of a plain-English match; the test fails loudly when the catalog lacks it.
function ids(map: string, gamemode: string): { map: string; mode: string } {
  const resolved = MapCatalog.instance.resolve(map, gamemode);
  if (!resolved) throw new Error(`${map} / ${gamemode} is not in the catalog`);
  return resolved;
}

describe("EraLock support on IOI", () => {
  const ioiOnly = ids("Yavin 4", "CO-OP Attack");
  const neither = ids("Hoth", "Galactic Assault");

  it("refuses an IOI-only cell under every shipped EraLock", () => {
    const catalog = BundledEraLockCatalog.instance;
    for (const mod of catalog.list()) {
      expect(catalog.isSupported(mod, ioiOnly.map, ioiOnly.mode), mod.id).toBe(false);
    }
  });

  it("still supports a cell on neither list", () => {
    const catalog = BundledEraLockCatalog.instance;
    for (const mod of catalog.list()) {
      expect(catalog.isSupported(mod, neither.map, neither.mode), mod.id).toBe(true);
    }
  });

  it("merges IOI into a manifest parsed with fromManifest", () => {
    const manifest = {
      schemaVersion: 1,
      mods: [{ id: "x", file: "X.fbmod", name: "X", version: "1", factions: ["a", "b"], shipped: true, unsupported: [] }],
    };
    const catalog = BundledEraLockCatalog.fromManifest(manifest);
    expect(catalog.isSupported(catalog.list()[0], ioiOnly.map, ioiOnly.mode)).toBe(false);
  });

  it("loads only the shipped rows: OT, Prequel, Sequel, Republic vs Empire, Republic vs First Order and Empire vs CIS", () => {
    const catalog = BundledEraLockCatalog.instance;
    expect(catalog.list().map((mod) => mod.id)).toEqual([
      "eralock-ot",
      "eralock-prequel",
      "eralock-sequel",
      "eralock-rep-emp",
      "eralock-rep-fo",
      "eralock-emp-cis",
    ]);
    expect(catalog.findForMatchup("galactic-republic", "galactic-empire")?.id).toBe("eralock-rep-emp");
    expect(catalog.findForMatchup("rebel-alliance", "galactic-republic")).toBeUndefined();
  });

  it("leaves native maps on the IOI table alone (no EraLock)", () => {
    expect(BundledEraLockCatalog.instance.isSupported(undefined, ioiOnly.map, ioiOnly.mode)).toBe(true);
    expect(IoiSupport.instance.isSupported(ioiOnly.map, ioiOnly.mode)).toBe(false);
  });
});
