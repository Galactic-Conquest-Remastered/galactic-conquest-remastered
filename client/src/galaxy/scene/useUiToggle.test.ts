// Key rules for the F1 map UI toggle.
import { describe, expect, it } from "vitest";
import { uiKeyAction } from "./useUiToggle.js";

const press = (key: string, repeat = false) => ({ key, repeat });

describe("uiKeyAction", () => {
  it("toggles on F1 where hiding is allowed", () => {
    expect(uiKeyAction(press("F1"), false, true)).toBe("toggle");
    expect(uiKeyAction(press("F1"), true, true)).toBe("toggle");
  });

  it("ignores F1 where the UI must stay up", () => {
    expect(uiKeyAction(press("F1"), false, false)).toBe("none");
  });

  it("ignores key repeat", () => {
    expect(uiKeyAction(press("F1", true), false, true)).toBe("none");
  });

  it("shows the UI on Escape only while hidden", () => {
    expect(uiKeyAction(press("Escape"), true, true)).toBe("show");
    expect(uiKeyAction(press("Escape"), false, true)).toBe("none");
  });

  it("leaves other keys alone", () => {
    expect(uiKeyAction(press("Tab"), true, true)).toBe("none");
  });
});
