// Saves are listed by their own mode, even when the campaign info could not be fetched.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PersistedSession } from "../net/SessionStore.js";
import { SessionCatalog } from "./SessionCatalog.js";

/** A Map-backed localStorage, as this test environment has none. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

// A hosted seat for match `id`.
function seat(id: string): PersistedSession {
  return {
    joinCode: "",
    serverOrigin: "http://127.0.0.1:1",
    matchID: id,
    playerID: "0",
    credentials: "secret",
    displayName: `Campaign ${id}`,
    savedAt: 1,
  };
}

describe("SessionCatalog saves by mode", () => {
  beforeAll(async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.spyOn(SessionCatalog.prototype as unknown as { fetchInfo: () => Promise<undefined> }, "fetchInfo").mockResolvedValue(undefined);
    const catalog = SessionCatalog.instance;
    await catalog.recordConnected({ persist: seat("mp"), role: "host", play: "pvp" });
    await catalog.recordConnected({ persist: seat("coop"), role: "host", play: "coop" });
    await catalog.recordConnected({ persist: seat("sp"), role: "host", play: "singleplayer" });
    await catalog.recordConnected({ persist: seat("joined"), role: "joiner" });
  });

  it("records the host flow's mode when the info fetch fails", () => {
    expect(SessionCatalog.instance.find("sp")?.play).toBe("singleplayer");
    expect(SessionCatalog.instance.find("coop")?.play).toBe("coop");
  });

  it.each([
    ["pvp", "mp"],
    ["coop", "coop"],
    ["singleplayer", "sp"],
  ] as const)("lists only the hosted %s saves in its list", (play, id) => {
    expect(SessionCatalog.instance.listSaves(play).map((entry) => entry.id)).toEqual([id]);
    expect(SessionCatalog.instance.listHostedSaves().map((entry) => entry.id).sort()).toEqual(["coop", "mp", "sp"]);
  });

  it("keeps a save's mode when it is reconnected without one", async () => {
    await SessionCatalog.instance.recordConnected({ persist: seat("coop"), role: "host" });
    expect(SessionCatalog.instance.find("coop")?.play).toBe("coop");
  });

  it("writes the mode into the saved row", () => {
    const rows = JSON.parse(localStorage.getItem("battlefront.conquest.catalog")!) as Array<{ matchID: string; play?: string }>;
    expect(Object.fromEntries(rows.map((row) => [row.matchID, row.play]))).toEqual({ mp: "pvp", coop: "coop", sp: "singleplayer", joined: "pvp" });
  });
});
