// SessionStore localStorage persistence tests.
import { describe, expect, it, beforeEach, vi } from "vitest";
import { SessionStore } from "./SessionStore.js";

describe("SessionStore", () => {
  beforeEach(() => {
    SessionStore.instance.clear();
  });

  it("round-trips persisted metadata", () => {
    SessionStore.instance.save({
      serverOrigin: "http://127.0.0.1:8000",
      matchID: "test1234",
      playerID: "0",
      credentials: "secret",
      displayName: "Host",
      joinCode: "127.0.0.1:8000/test1234",
      savedAt: Date.now(),
    });
    const loaded = SessionStore.instance.load();
    expect(loaded?.playerID).toBe("0");
    expect(loaded?.credentials).toBe("secret");
  });

  it("falls back to the in-memory record when stored JSON is corrupt", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    SessionStore.instance.save({
      serverOrigin: "http://127.0.0.1:8000",
      matchID: "mem1",
      playerID: "2",
      credentials: "secret",
      displayName: "Joiner",
      savedAt: 1,
    });
    stored.set("battlefront.conquest.session", "{not json");

    expect(SessionStore.instance.load()?.matchID).toBe("mem1");
    vi.unstubAllGlobals();
  });

  it("forgets the seat after clear", () => {
    SessionStore.instance.save({
      serverOrigin: "http://127.0.0.1:8000",
      matchID: "gone",
      playerID: "0",
      credentials: "secret",
      displayName: "Host",
      savedAt: 1,
    });

    SessionStore.instance.clear();

    expect(SessionStore.instance.load()).toBeUndefined();
  });
});
