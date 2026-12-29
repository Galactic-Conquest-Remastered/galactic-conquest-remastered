// The Surrender button: solo always, co-op only a commander alone in the match, PvP never.
import { describe, expect, it } from "vitest";
import { maySurrender, type SurrenderInput } from "./surrender.js";

const alone: SurrenderInput = { play: "coop", isCommander: true, others: 0, participates: true };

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

  it("offers nothing on a battle the viewer's side is not in", () => {
    expect(maySurrender({ ...alone, play: "singleplayer", participates: false })).toBe(false);
  });
});
