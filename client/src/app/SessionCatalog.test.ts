// Singleplayer saves stay out of multiplayer hosting, even when the campaign info could not be fetched.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PersistedSession } from "../net/SessionStore.js";
import { SessionCatalog } from "./SessionCatalog.js";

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

describe("SessionCatalog multiplayer saves", () => {
  beforeAll(async () => {
    vi.spyOn(SessionCatalog.prototype as unknown as { fetchInfo: () => Promise<undefined> }, "fetchInfo").mockResolvedValue(undefined);
    const catalog = SessionCatalog.instance;
    await catalog.recordConnected({ persist: seat("mp"), role: "host", singleplayer: false });
    await catalog.recordConnected({ persist: seat("sp"), role: "host", singleplayer: true });
    await catalog.recordConnected({ persist: seat("joined"), role: "joiner" });
  });

  it("records the host flow's singleplayer flag when the info fetch fails", () => {
    expect(SessionCatalog.instance.find("sp")?.singleplayer).toBe(true);
  });

  it("lists hosted multiplayer saves only", () => {
    expect(SessionCatalog.instance.listMultiplayerSaves().map((entry) => entry.id)).toEqual(["mp"]);
    expect(SessionCatalog.instance.listHostedSaves().map((entry) => entry.id).sort()).toEqual(["mp", "sp"]);
  });
});
