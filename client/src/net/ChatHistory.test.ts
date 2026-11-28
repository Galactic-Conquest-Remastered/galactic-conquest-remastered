// Checks that chat history merges by log number, keeps order, drops repeats, and records refusals.
import { describe, expect, it } from "vitest";
import { ChatHistory } from "./ChatHistory.js";
import type { ChatLine } from "./wire/chat.js";

/** A line with log number `seq`. */
function line(seq: number): ChatLine {
  return { seq, at: seq * 1000, channel: "all", side: "a", player: "0", name: "Han", text: `line ${seq}` };
}

describe("ChatHistory", () => {
  it("keeps lines in log order and ignores ones it already holds", () => {
    const history = ChatHistory.empty().merge([line(2), line(3)]).merge([line(1), line(3), line(4)]);
    expect(history.lines.map((held) => held.seq)).toEqual([1, 2, 3, 4]);
  });

  it("returns the same history when nothing is new", () => {
    const history = ChatHistory.empty().merge([line(1)]);
    expect(history.merge([line(1)])).toBe(history);
  });

  it("keeps only the newest 200 lines", () => {
    const many = Array.from({ length: 250 }, (_, index) => line(index + 1));
    const history = ChatHistory.empty().merge(many);
    expect(history.lines).toHaveLength(200);
    expect(history.lines[0]?.seq).toBe(51);
  });

  it("records a refusal without touching the lines", () => {
    const history = ChatHistory.empty().merge([line(1)]).refused("rate-limited", 99);
    expect(history.notice).toEqual({ reason: "rate-limited", at: 99 });
    expect(history.lines).toHaveLength(1);
  });
});
