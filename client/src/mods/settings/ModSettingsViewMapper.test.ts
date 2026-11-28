// ModSettingsViewMapper reorder and removal.
import { describe, expect, it } from "vitest";
import {
  ModSettingsViewMapper,
  type ModSettingsEntry,
} from "./ModSettingsViewMapper.js";

const mapper = ModSettingsViewMapper.instance;

const SAMPLE: ModSettingsEntry[] = [
  { name: "Alpha", version: "1.0", fileSize: 18 * 1024 * 1024, nexusModId: 1, nexusFileId: 10 },
  { name: "Beta", version: "2.0", fileSize: 420 * 1024 * 1024, nexusModId: 2, nexusFileId: 20 },
  { name: "Gamma", version: "0.9", nexusModId: 3, nexusFileId: 30 },
];

describe("ModSettingsViewMapper", () => {
  it("removes a mod by key", () => {
    const key = mapper.modKey(SAMPLE[1]!);
    const next = mapper.removeMod(SAMPLE, key);
    expect(next).toHaveLength(2);
    expect(next.map((m) => m.name)).toEqual(["Alpha", "Gamma"]);
  });

  it("moveMod reorders without dropping entries", () => {
    const next = mapper.moveMod(SAMPLE, 0, 2);
    expect(next.map((m) => m.name)).toEqual(["Beta", "Gamma", "Alpha"]);
  });

  it("moveMod clamps out-of-range targets", () => {
    const next = mapper.moveMod(SAMPLE, 2, 99);
    expect(next.map((m) => m.name)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("rows expose sync labels when requested", () => {
    const key = mapper.modKey(SAMPLE[0]!);
    const rows = mapper.rows(SAMPLE, { [key]: { synced: 41, total: 44 } }, true);
    expect(rows[0]?.syncLabel).toBe("41 / 44");
  });
});
