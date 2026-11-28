// usePresence keeps a removed notice mounted as `leaving` at its old place until the slide-out time passes.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePresence, type Presence } from "./usePresence.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seen: Presence<string>[] = [];

// Renders the hook over `items` and records its output.
function Probe({ items }: { items: string[] }) {
  seen = usePresence(items, (item) => item, 300);
  return null;
}

describe("usePresence", () => {
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("keeps a removed item in place as leaving, then drops it after the exit time", () => {
    act(() => root.render(createElement(Probe, { items: ["a", "b", "c"] })));
    act(() => root.render(createElement(Probe, { items: ["a", "c"] })));
    expect(seen.map((entry) => [entry.key, entry.leaving])).toEqual([["a", false], ["b", true], ["c", false]]);
    act(() => vi.advanceTimersByTime(299));
    expect(seen.some((entry) => entry.key === "b")).toBe(true);
    act(() => vi.advanceTimersByTime(20));
    expect(seen.map((entry) => entry.key)).toEqual(["a", "c"]);
  });

  it("brings a leaving item back as live when it returns", () => {
    act(() => root.render(createElement(Probe, { items: ["a"] })));
    act(() => root.render(createElement(Probe, { items: [] })));
    act(() => root.render(createElement(Probe, { items: ["a"] })));
    expect(seen).toEqual([{ key: "a", item: "a", leaving: false }]);
  });
});
