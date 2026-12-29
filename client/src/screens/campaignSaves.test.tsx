// The campaign list's saves: opening a campaign, and renaming, deleting and loading what is in it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Play } from "@shared/game/play.js";
import type { CampaignSaves } from "../app/LocalSaves.js";
import { SessionCatalog } from "../app/SessionCatalog.js";
import { HostSelectScreen, type HostSelectMode } from "./HostSelectScreen.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** This PC's disk, as the desktop shell would answer for it. */
const disk = vi.hoisted(() => ({
  campaigns: new Map<string, CampaignSaves>(),
  calls: [] as { command: string; args: Record<string, string> }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: Record<string, string>) => {
    disk.calls.push({ command, args });
    const saves = disk.campaigns.get(args.matchId!);
    if (command === "local_campaign_saves") return saves ?? null;
    if (command === "local_save_delete" && saves) saves.saves = saves.saves.filter((save) => save.id !== args.saveId);
    if (command === "local_save_rename" && saves) {
      saves.saves = saves.saves.map((save) => (save.id === args.saveId ? { ...save, name: args.name! } : save));
    }
    if (command === "local_campaign_delete") disk.campaigns.delete(args.matchId!);
    return undefined;
  },
}));

let host: HTMLDivElement;
let root: Root;
const onHost = vi.fn();

/** A moment on the viewer's own clock. */
const at = (hour: number, minute: number) => new Date(2026, 11, 29, hour, minute).getTime();

/** Adds a hosted campaign with an autosave and two saves. */
async function campaign(id: string, name: string, play: Play = "singleplayer"): Promise<void> {
  const persist = {
    joinCode: "",
    serverOrigin: "http://127.0.0.1:1",
    matchID: id,
    playerID: "0",
    credentials: "secret",
    displayName: name,
    savedAt: 1,
  };
  await SessionCatalog.instance.recordConnected({ persist, role: "host", play });
  SessionCatalog.instance.rename(id, name);
  disk.campaigns.set(id, {
    autosave: { turn: 6, savedAt: at(16, 30) },
    saves: [
      { id: `${id}-new`, name: "Before Hoth", turn: 5, savedAt: at(15, 5) },
      { id: `${id}-old`, name: `${name} - Turn 2`, turn: 2, savedAt: at(9, 16) },
    ],
  });
}

/** Renders the list and waits for the disk to answer. */
async function show(mode: HostSelectMode = "singleplayer"): Promise<void> {
  await act(async () => root.render(createElement(HostSelectScreen, { mode, onBack: () => {}, onHost })));
}

/** Clicks an element and lets what it started finish. */
async function click(element: Element | null | undefined, init: MouseEventInit = {}): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

/** The button reading `text` under `scope`. */
const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text);

/** The campaign row reading `name`. */
const row = (name: string) => [...host.querySelectorAll(".hs-row")].find((node) => node.querySelector(".hs-row-name")?.textContent === name)!;

/** The save rows of campaign `name`. */
const savesOf = (name: string) => [...row(name).parentElement!.querySelectorAll(".sv-row")];

/** The names of campaign `name`'s save rows. */
const saveNames = (name: string) => savesOf(name).map((node) => node.querySelector(".sv-name")!.textContent);

/** The save row of `campaignName` named `save`. */
const saveRow = (campaignName: string, save: string) =>
  savesOf(campaignName).find((node) => node.querySelector(".sv-name")!.textContent === save)!.querySelector(".sv-pick");

/** The buttons of the screen's action bar. */
const actions = () => [...host.querySelectorAll(".hs-acts button")].map((node) => node.textContent?.trim());

/** The dialog on screen. */
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

/** Types `value` into a controlled input. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  for (const entry of [...SessionCatalog.instance.list()]) SessionCatalog.instance.remove(entry.id);
  disk.campaigns.clear();
  disk.calls.length = 0;
  onHost.mockReset();
  vi.spyOn(SessionCatalog.prototype as unknown as { fetchInfo: () => Promise<undefined> }, "fetchInfo").mockResolvedValue(undefined);
  await campaign("hoth", "Hoth front");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("a campaign in the list", () => {
  it("opens and closes on a click, saying which it is", async () => {
    await show();
    expect(row("Hoth front").getAttribute("aria-expanded")).toBe("false");

    await click(row("Hoth front"));
    expect(row("Hoth front").getAttribute("aria-expanded")).toBe("true");
    expect(row("Hoth front").parentElement!.querySelector(".hs-saves")!.classList.contains("is-open")).toBe(true);

    await click(row("Hoth front"));
    expect(row("Hoth front").getAttribute("aria-expanded")).toBe("false");
  });

  it("lists the autosave first, then the saves newest first, each with its turn, date and time", async () => {
    await show();
    await click(row("Hoth front"));

    expect(saveNames("Hoth front")).toEqual(["Autosave", "Before Hoth", "Hoth front - Turn 2"]);
    const facts = savesOf("Hoth front").map((node) => [...node.querySelectorAll(".sv-facts span")].map((span) => span.textContent));
    expect(facts).toEqual([
      ["Turn 6", "Dec 29, 2026", "4:30 PM"],
      ["Turn 5", "Dec 29, 2026", "3:05 PM"],
      ["Turn 2", "Dec 29, 2026", "9:16 AM"],
    ]);
  });

  it("says when its save is not on this PC", async () => {
    disk.campaigns.clear();
    await show();
    expect(row("Hoth front").parentElement!.querySelector(".hs-note")!.textContent).toBe("No save on this PC");
  });

  it("is played as it stands, or from the autosave, without asking", async () => {
    await show();
    await click(button("Play"));
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Autosave"));
    await click(button("Play"));

    expect(onHost.mock.calls.map(([chosen, save]) => [chosen.id, save])).toEqual([
      [expect.any(String), undefined],
      [expect.any(String), undefined],
    ]);
    expect(dialog()).toBeNull();
  });

  it("never offers to rename, delete or override the autosave", async () => {
    await show();
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Autosave"));

    expect(actions()).toEqual(["Back", "Play"]);
  });
});

describe("loading a save from the list", () => {
  it("asks first, then hosts the campaign from that save", async () => {
    await show();
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Before Hoth"));
    await click(button("Play"));
    expect(dialog()!.textContent).toContain("Load save?");
    expect(onHost).not.toHaveBeenCalled();

    await click(button("Load", dialog()!));

    expect(onHost).toHaveBeenCalledWith(expect.objectContaining({ name: "Hoth front" }), "hoth-new");
  });

  it("does nothing when the player cancels", async () => {
    await show("pvp");
    await campaign("duel", "Duel", "pvp");
    await show("pvp");
    await click(row("Duel"));
    await click(saveRow("Duel", "Before Hoth"));
    await click(button("Host"));
    await click(button("Cancel", dialog()!));

    expect(onHost).not.toHaveBeenCalled();
  });
});

describe("changing saves from the list", () => {
  it("renames one save", async () => {
    await show();
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Before Hoth"));
    await click(button("Rename"));
    await type(dialog()!.querySelector("input")!, "  Echo Base  ");
    await click(button("Rename", dialog()!));

    expect(disk.calls.find((call) => call.command === "local_save_rename")?.args).toEqual({
      matchId: expect.any(String),
      saveId: "hoth-new",
      name: "Echo Base",
    });
    expect(saveNames("Hoth front")).toEqual(["Autosave", "Echo Base", "Hoth front - Turn 2"]);
  });

  it("deletes one save only after a confirm, and keeps the campaign", async () => {
    await show();
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Before Hoth"));
    await click(button("Delete"));
    expect(dialog()!.textContent).toContain("Before Hoth cannot be brought back.");
    expect(disk.calls.some((call) => call.command === "local_save_delete")).toBe(false);

    await click(button("Delete", dialog()!));

    expect(saveNames("Hoth front")).toEqual(["Autosave", "Hoth front - Turn 2"]);
    expect(disk.calls.some((call) => call.command === "local_campaign_delete")).toBe(false);
  });

  it("renames the campaign, and refuses another campaign's name", async () => {
    await campaign("endor", "Endor");
    await show("manage");
    await click(row("Hoth front"));
    await click(button("Rename"));
    await type(dialog()!.querySelector("input")!, "endor");
    expect(dialog()!.textContent).toContain("Another campaign has that name.");
    expect(button("Rename", dialog()!)!.disabled).toBe(true);

    await type(dialog()!.querySelector("input")!, "Echo Base");
    await click(button("Rename", dialog()!));

    expect(row("Echo Base")).toBeDefined();
    expect(disk.calls.find((call) => call.command === "local_campaign_rename")?.args.name).toBe("Echo Base");
  });

  it("deletes a campaign and all its saves after a warning", async () => {
    await show("manage");
    await click(button("Delete"));
    expect(dialog()!.textContent).toContain("The campaign and all its saves are erased. This cannot be undone.");

    await click(button("Delete", dialog()!));

    expect(disk.calls.some((call) => call.command === "local_campaign_delete")).toBe(true);
    expect(host.querySelectorAll(".hs-row")).toHaveLength(0);
  });

  it("deletes several campaigns picked with Ctrl", async () => {
    await campaign("endor", "Endor");
    await show("manage");
    await click(row("Hoth front"), { ctrlKey: true });
    await click(button("Delete (2)"));
    await click(button("Delete", dialog()!));

    expect(disk.calls.filter((call) => call.command === "local_campaign_delete")).toHaveLength(2);
  });

  it("offers no way to host from the saved campaigns card", async () => {
    await show("manage");
    await click(row("Hoth front"));
    await click(saveRow("Hoth front", "Before Hoth"));

    expect(actions()).toEqual(["Back", "Rename", "Delete"]);
  });
});
