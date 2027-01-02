// The Surrender and Win buttons: cheats give both to anyone in the battle; else surrender is solo or a lone co-op commander.
import { describe, expect, it } from "vitest";
import { maySurrender, mayWin, type SurrenderInput } from "./surrender.js";

const alone: SurrenderInput = { play: "coop", isCommander: true, others: 0, participates: true, cheats: false };

describe("maySurrender", () => {
  it("offers a co-op commander alone in the match the button", () => {
    expect(maySurrender(alone)).toBe(true);
  });

  it("takes it away once anyone else is connected, and gives it back when they leave", () => {
    expect(maySurrender({ ...alone, others: 1 })).toBe(false);
    expect(maySurrender({ ...alone, others: 0 })).toBe(true);
  });

  it("never offers it to a co-op player who is not the commander", () => {
    expect(maySurrender({ ...alone, isCommander: false })).toBe(false);
  });

  it("always offers it in singleplayer and never in PvP", () => {
    expect(maySurrender({ ...alone, play: "singleplayer" })).toBe(true);
    expect(maySurrender({ ...alone, play: "pvp" })).toBe(false);
  });

  it("with cheats offers both to anyone in the battle, in every mode", () => {
    for (const play of ["singleplayer", "coop", "pvp"] as const) {
      const crowded = { ...alone, play, isCommander: false, others: 3, cheats: true };
      expect(maySurrender(crowded)).toBe(true);
      expect(mayWin(crowded)).toBe(true);
      expect(mayWin({ ...crowded, participates: false })).toBe(false);
    }
  });

  it("never offers the instant win without cheats", () => {
    expect(mayWin(alone)).toBe(false);
  });

  it("offers nothing on a battle the viewer's side is not in", () => {
    expect(maySurrender({ ...alone, play: "singleplayer", participates: false })).toBe(false);
  });
});
