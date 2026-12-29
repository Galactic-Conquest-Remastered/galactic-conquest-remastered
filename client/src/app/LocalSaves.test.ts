// The desktop calls for this PC's saves, and the campaign list staying in step with what they did on disk.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSaves } from "./LocalSaves.js";
import { SessionCatalog } from "./SessionCatalog.js";

const shell = vi.hoisted(() => ({ inApp: true, invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: shell.invoke, isTauri: () => shell.inApp }));

/** Adds a hosted campaign to the list, as a connect does. */
async function listed(id: string): Promise<void> {
  const persist = {
    joinCode: "",
    serverOrigin: "http://127.0.0.1:1",
    matchID: id,
    playerID: "0",
    credentials: "secret",
    displayName: "Host",
    savedAt: 1,
  };
  await SessionCatalog.instance.recordConnected({ persist, role: "host", play: "singleplayer" });
}

/** The listed campaign's name, or undefined when it is not listed. */
const nameOf = (id: string) => SessionCatalog.instance.list().find((entry) => entry.matchID === id)?.campaignName;

beforeEach(async () => {
  shell.inApp = true;
  vi.spyOn(SessionCatalog.prototype as unknown as { fetchInfo: () => Promise<undefined> }, "fetchInfo").mockResolvedValue(undefined);
  shell.invoke.mockReset().mockResolvedValue(undefined);
  await listed("abcd");
  // Listing a campaign calls the shell too (the seat's credentials); only the calls after it matter here.
  shell.invoke.mockClear();
});

describe("renaming a campaign", () => {
  it("renames it on disk and then in the list, keeping the rest of its row", async () => {
    const before = SessionCatalog.instance.list().find((entry) => entry.matchID === "abcd")!;

    const renamed = await LocalSaves.instance.renameCampaign("abcd", "Outer Rim");

    expect(renamed.isOk).toBe(true);
    expect(shell.invoke).toHaveBeenCalledWith("local_campaign_rename", { matchId: "abcd", name: "Outer Rim" });
    const after = SessionCatalog.instance.list().find((entry) => entry.matchID === "abcd")!;
    expect(after).toEqual({ ...before, campaignName: "Outer Rim" });
  });

  it("leaves the list alone when the shell refuses, and says why", async () => {
    const before = nameOf("abcd");
    shell.invoke.mockRejectedValue("Stop hosting before changing saves.");

    const renamed = await LocalSaves.instance.renameCampaign("abcd", "Outer Rim");

    expect(renamed.isErr && renamed.error).toBe("Stop hosting before changing saves.");
    expect(nameOf("abcd")).toBe(before);
  });

  it("writes the new name to the stored list, so it is still there after the app restarts", async () => {
    const setItem = vi.fn<(key: string, value: string) => void>();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem: () => {} });

    await LocalSaves.instance.renameCampaign("abcd", "Outer Rim");

    expect(setItem).toHaveBeenLastCalledWith("battlefront.conquest.catalog", expect.stringContaining("Outer Rim"));
    vi.unstubAllGlobals();
  });
});

describe("deleting a campaign", () => {
  it("drops it from the list once its folder is gone", async () => {
    await LocalSaves.instance.deleteCampaign("abcd");

    expect(shell.invoke).toHaveBeenCalledWith("local_campaign_delete", { matchId: "abcd" });
    expect(nameOf("abcd")).toBeUndefined();
  });

  it("keeps it listed when the folder could not be erased", async () => {
    shell.invoke.mockRejectedValue(new Error("in use"));

    const deleted = await LocalSaves.instance.deleteCampaign("abcd");

    expect(deleted.isErr && deleted.error).toBe("Could not delete the campaign.");
    expect(nameOf("abcd")).toBeDefined();
  });
});

describe("single saves", () => {
  it("sends the campaign and the save to the shell", async () => {
    await LocalSaves.instance.renameSave("abcd", "s1", "Before Hoth");
    await LocalSaves.instance.deleteSave("abcd", "s1");

    expect(shell.invoke.mock.calls).toEqual([
      ["local_save_rename", { matchId: "abcd", saveId: "s1", name: "Before Hoth" }],
      ["local_save_delete", { matchId: "abcd", saveId: "s1" }],
    ]);
  });

  it("answers nothing on disk in a plain browser, without calling the shell", async () => {
    shell.inApp = false;

    const read = await LocalSaves.instance.campaignSaves("abcd");

    expect(read.isOk && read.value).toBeNull();
    expect(shell.invoke).not.toHaveBeenCalled();
  });
});
