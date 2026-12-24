// Chat peek: what opens it, the 6 s idle fade, restarts, holding after a send, and dismissal.
import { describe, expect, it } from "vitest";
import type { ChatLine } from "../net/wire/chat.js";
import { ChatPeek, PEEK_FADE_MS, PEEK_MS } from "./ChatPeek.js";

const peek = ChatPeek.instance;
const SELF = "2";

/** A chat line from `player`, said at server time `at`. */
function line(seq: number, player: string, at = 0): ChatLine {
  return { seq, at, channel: "all", side: "a", player, name: `P${player}`, text: "hi" };
}

describe("ChatPeek", () => {
  it("does not open for lines held when the window mounts", () => {
    const state = peek.seed([line(1, "1"), line(2, "3")]);
    expect(peek.phase(state, 0)).toBe("hidden");
    expect(peek.next(state, [line(1, "1"), line(2, "3")], 0, 0)).toBe(state);
  });

  it("opens for another player's new line and fades 6 s later", () => {
    const state = peek.next(peek.seed([]), [line(1, "1", 1000)], 50, 1000);
    expect(peek.phase(state, 50)).toBe("shown");
    expect(peek.phase(state, 50 + PEEK_MS - 1)).toBe("shown");
    expect(peek.phase(state, 50 + PEEK_MS)).toBe("fading");
    expect(peek.phase(state, 50 + PEEK_MS + PEEK_FADE_MS)).toBe("hidden");
  });

  it("opens for the viewer's own line the same way", () => {
    const state = peek.next(peek.seed([]), [line(1, SELF)], 0, 0);
    expect(state.lastSeq).toBe(1);
    expect(peek.phase(state, PEEK_MS - 1)).toBe("shown");
  });

  it("opens when a player joins, once per join", () => {
    const joins = [{ id: 1, name: "Han", afterSeq: 0 }];
    const state = peek.next(peek.seed([]), [], 50, 0, joins);
    expect(peek.phase(state, 50)).toBe("shown");
    expect(peek.next(state, [], 50 + PEEK_MS, 0, joins)).toBe(state);
  });

  it("does not open for history lines older than the idle time", () => {
    const state = peek.next(peek.seed([]), [line(1, "1", 0)], 0, PEEK_MS);
    expect(peek.phase(state, 0)).toBe("hidden");
  });

  it("restarts the 6 s on each new line, the viewer's own included", () => {
    const first = peek.next(peek.seed([]), [line(1, "1")], 0, 0);
    const second = peek.next(first, [line(1, "1"), line(2, SELF, 4000)], 4000, 4000);
    expect(peek.phase(second, PEEK_MS + 100)).toBe("shown");
    expect(peek.phase(second, 4000 + PEEK_MS)).toBe("fading");
  });

  it("holds the chat open for 6 s after a send, before the line comes back", () => {
    const held = peek.hold(peek.seed([]), 1000);
    expect(peek.phase(held, 1000 + PEEK_MS - 1)).toBe("shown");
    expect(peek.phase(held, 1000 + PEEK_MS)).toBe("fading");
  });

  it("stays closed once dismissed", () => {
    const open = peek.next(peek.seed([]), [line(1, "1")], 0, 0);
    expect(peek.phase(peek.dismiss(open), 0)).toBe("hidden");
  });

  it("schedules the next phase change", () => {
    const state = peek.next(peek.seed([]), [line(1, "1")], 0, 0);
    expect(peek.untilChange(state, 1000)).toBe(PEEK_MS - 1000);
    expect(peek.untilChange(state, PEEK_MS + 50)).toBe(PEEK_FADE_MS - 50);
    expect(peek.untilChange(state, PEEK_MS + PEEK_FADE_MS)).toBeNull();
    expect(peek.untilChange(peek.seed([]), 0)).toBeNull();
  });
});
