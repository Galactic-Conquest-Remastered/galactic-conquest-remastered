// The host's load list is sent once, then only when it changes, until the sync is stopped.
import { describe, expect, it } from "vitest";
import { syncOwnMods } from "./ownModsSync.js";

describe("syncOwnMods", () => {
  it("sends the list now and again only when it changes", () => {
    const listeners = new Set<() => void>();
    const source = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    let mods = [{ name: "IOI", version: "1" }];
    const sent: string[][] = [];
    const stop = syncOwnMods([source], () => mods, (list) => sent.push(list.map((mod) => mod.name)));
    listeners.forEach((listener) => listener());
    mods = [...mods, { name: "Skin", version: "1" }];
    listeners.forEach((listener) => listener());
    stop();
    expect(listeners.size).toBe(0);
    expect(sent).toEqual([["IOI"], ["IOI", "Skin"]]);
  });
});
