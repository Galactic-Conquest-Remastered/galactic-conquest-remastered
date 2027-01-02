// How a save's date and time read, and the names new and overridden saves take.
import { describe, expect, it } from "vitest";
import { defaultSaveName, formatSaveDate, formatSaveTime, MAX_SAVE_NAME, overriddenSaveName } from "./saveFormat.js";

/** A moment on the viewer's own clock. */
const at = (hour: number, minute: number) => new Date(2026, 11, 29, hour, minute).getTime();

describe("a save's date and time", () => {
  it("reads in the viewer's time zone", () => {
    expect(formatSaveDate(at(15, 5))).toBe("Dec 29, 2026");
  });

  it.each([
    [0, 0, "12:00 AM"],
    [9, 16, "9:16 AM"],
    [12, 0, "12:00 PM"],
    [15, 5, "3:05 PM"],
    [23, 59, "11:59 PM"],
  ])("reads %i:%i on a 12-hour clock as %s", (hour, minute, shown) => {
    expect(formatSaveTime(at(hour, minute))).toBe(shown);
  });
});

describe("a new save's name", () => {
  it("is the campaign and its turn", () => {
    expect(defaultSaveName("Outer Rim", 4, [])).toBe("Outer Rim - Turn 4");
  });

  it("is numbered past the ones already there, whatever their case", () => {
    expect(defaultSaveName("Outer Rim", 4, ["outer rim - turn 4", "Outer Rim - Turn 4 (2)"])).toBe("Outer Rim - Turn 4 (3)");
  });

  it("fits the server's limit under a long campaign name", () => {
    const name = defaultSaveName("x".repeat(80), 123, []);
    expect(name).toHaveLength(MAX_SAVE_NAME);
    expect(name.endsWith(" - Turn 123")).toBe(true);
  });

  it("does not cut a character in half", () => {
    const name = defaultSaveName("\u{1F680}".repeat(80), 1, []);
    expect([...name].every((char) => char === "\u{1F680}" || " -Turn1".includes(char))).toBe(true);
  });
});

describe("an overridden save's name", () => {
  it.each(["Outer Rim - Turn 2", "Outer Rim - Turn 2 (3)", "Old campaign name - Turn 2"])(
    "moves %s on to the new turn",
    (name) => {
      expect(overriddenSaveName({ name, turn: 2 }, "Outer Rim", 9, [])).toBe("Outer Rim - Turn 9");
    },
  );

  it.each(["Before Hoth", "Outer Rim - Turn 7", "Turn 2"])("keeps %s, which the player chose", (name) => {
    expect(overriddenSaveName({ name, turn: 2 }, "Outer Rim", 9, [])).toBe(name);
  });
});
