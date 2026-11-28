// GcInfoSchema defaults for servers that predate hostingMode and modsEditable.
import { describe, expect, it } from "vitest";
import { GcInfoSchema } from "./gcSchemas.js";

describe("GcInfoSchema", () => {
  it("defaults hostingMode to local and modsEditable to false", () => {
    const info = GcInfoSchema.parse({
      name: "n",
      factions: {
        a: { id: "rebel-alliance", name: "Rebel Alliance" },
        b: { id: "galactic-empire", name: "Galactic Empire" },
      },
      matchID: "m",
      players: 1,
      max: 4,
      phase: "lobby",
      joinPasswordRequired: false,
    });
    expect(info.hostingMode).toBe("local");
    expect(info.modsEditable).toBe(false);
    expect(info.factions).toEqual({
      a: { id: "rebel-alliance", name: "Rebel Alliance" },
      b: { id: "galactic-empire", name: "Galactic Empire" },
    });
  });
});
