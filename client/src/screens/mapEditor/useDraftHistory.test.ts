// Tests for the map editor undo/redo history: quick edits merge, later edits split, redo clears on a new edit.
import { describe, expect, it } from "vitest";
import { historyReducer } from "./useDraftHistory";

const fresh = (value: number) => ({ past: [] as number[], present: value, future: [] as number[], lastEditAt: 0 });
const edit = (at: number, to: number) => ({ kind: "edit" as const, at, update: () => to });

describe("historyReducer", () => {
  it("merges quick edits into one undo step", () => {
    let s = fresh(0);
    s = historyReducer(s, edit(1000, 1));
    s = historyReducer(s, edit(1200, 2));
    s = historyReducer(s, edit(1400, 3));
    expect(s.present).toBe(3);
    s = historyReducer(s, { kind: "undo" });
    expect(s.present).toBe(0);
    expect(s.past).toEqual([]);
  });

  it("keeps edits that are apart as separate steps", () => {
    let s = fresh(0);
    s = historyReducer(s, edit(1000, 1));
    s = historyReducer(s, edit(2000, 2));
    s = historyReducer(s, { kind: "undo" });
    expect(s.present).toBe(1);
    s = historyReducer(s, { kind: "undo" });
    expect(s.present).toBe(0);
  });

  it("redoes what was undone, and a new edit clears the redo stack", () => {
    let s = fresh(0);
    s = historyReducer(s, edit(1000, 1));
    s = historyReducer(s, edit(2000, 2));
    s = historyReducer(s, { kind: "undo" });
    s = historyReducer(s, { kind: "redo" });
    expect(s.present).toBe(2);
    s = historyReducer(s, { kind: "undo" });
    s = historyReducer(s, edit(3000, 9));
    expect(s.future).toEqual([]);
    expect(historyReducer(s, { kind: "redo" })).toBe(s);
  });

  it("ignores undo and redo when there is nothing to step through", () => {
    const s = fresh(5);
    expect(historyReducer(s, { kind: "undo" })).toBe(s);
    expect(historyReducer(s, { kind: "redo" })).toBe(s);
  });

  it("ignores an edit that changes nothing", () => {
    const s = fresh(5);
    expect(historyReducer(s, { kind: "edit", at: 1, update: (c) => c })).toBe(s);
  });
});
