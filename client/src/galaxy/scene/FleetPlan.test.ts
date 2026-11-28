// Checks the split-vote rows and the single-player rule.
import { describe, expect, it } from "vitest";
import { FleetPlan } from "./FleetPlan.js";

const nameOf = (id: string) => id.toUpperCase();
const base = { fleetId: "1", order: null, voters: 4, nameOf };

describe("FleetPlan", () => {
  it("shows commander move plus other destination votes", () => {
    const rows = FleetPlan.instance.build({
      ...base,
      order: { kind: "move", to: "x" },
      votes: { corellia: 2, naboo: 1 },
    });
    expect(rows.map((r) => [r.kind, r.count, r.lead])).toEqual([
      ["move", 1, true],
      ["move", 2, false],
      ["move", 1, false],
    ]);
  });

  it("merges matching votes into the commander row", () => {
    const rows = FleetPlan.instance.build({
      ...base,
      order: { kind: "move", to: "corellia" },
      votes: { corellia: 2 },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(3);
  });

  it("hides counts and vote rows for a single-player faction", () => {
    const rows = FleetPlan.instance.build({
      ...base,
      voters: 1,
      order: { kind: "move", to: "x" },
      votes: { corellia: 1 },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBeNull();
  });

  it("is empty when nobody has a plan", () => {
    expect(FleetPlan.instance.build(base)).toEqual([]);
  });
});
