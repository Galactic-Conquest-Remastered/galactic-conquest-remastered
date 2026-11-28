// Checks chat row colors, channel tags, join lines, and that every held line becomes a row.
import { describe, expect, it } from "vitest";
import type { ChatLine } from "../net/wire/chat.js";
import { ChatRows } from "./ChatRows.js";

/** A line from seat `player` on `side`. */
function line(seq: number, player: string, side: "a" | "b" | null, channel: "all" | "team" = "all"): ChatLine {
  return { seq, at: 0, channel, side, player, name: `P${player}`, text: "hi" };
}

const viewer = { side: "a" as const, hostId: "9" };

describe("ChatRows", () => {
  it("colors own side, the other side, and the host", () => {
    const rows = ChatRows.instance.build([line(1, "1", "a"), line(2, "2", "b"), line(3, "9", "b")], viewer, "all");
    expect(rows.map((row) => row.tone)).toEqual(["own", "foe", "host"]);
  });

  it("leaves names plain for a viewer without a side", () => {
    const rows = ChatRows.instance.build([line(1, "1", "a")], { side: null, hostId: null }, "all");
    expect(rows[0]?.tone).toBe("plain");
  });

  it("tags lines from the channel that is not open", () => {
    const rows = ChatRows.instance.build([line(1, "1", "a", "team"), line(2, "2", "b")], viewer, "team");
    expect(rows.map((row) => row.tag)).toEqual([null, "All"]);
  });

  it("keeps every line so the window can scroll back", () => {
    const rows = ChatRows.instance.build([line(1, "1", "a"), line(2, "1", "a"), line(3, "1", "a")], viewer, "all");
    expect(rows.map((row) => row.key)).toEqual(["1", "2", "3"]);
  });

  it("slots join lines after the chat line that was newest when the player appeared", () => {
    const lines = [line(1, "1", "a"), line(2, "1", "a")];
    const rows = ChatRows.instance.build(lines, viewer, "all");
    const presence = [
      { id: 1, name: "Early", afterSeq: 0 },
      { id: 2, name: "Mid", afterSeq: 1 },
      { id: 3, name: "Late", afterSeq: 2 },
    ];
    const merged = ChatRows.instance.withPresence(lines, rows, presence);
    expect(merged.map((row) => row.key)).toEqual(["p1", "1", "p2", "2", "p3"]);
    expect(merged[0]).toMatchObject({ name: "Early", text: "joined", system: true });
  });

  it("names only players the window had not seen", () => {
    const known = new Set(["1"]);
    expect(ChatRows.instance.joined(known, [{ id: "1", name: "A" }, { id: "2", name: "B" }])).toEqual(["B"]);
  });
});
