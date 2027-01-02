// The Escape menu's Save and Load: who is offered them, and that nothing is lost without a confirm.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Play } from "@shared/game/play.js";
import { AppSessionProvider } from "../app/AppSession.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import type { SaveAction } from "../net/wire/http.js";
import type { CampaignView } from "../net/wire/view.js";
import { GalaxyHud } from "./GalaxyHud.js";
import { MockConquestSession } from "./model/MockConquestSession.js";
import { aggregateOf, fixtureView } from "./model/testing/fixtureViews.js";
import { SaveFilesDialog, type SaveFilesMode } from "./SaveFilesDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  SessionStore.instance.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Renders inside `session`. */
async function show(session: ConquestSession | MockConquestSession, element: ReactElement): Promise<void> {
  await act(async () => root.render(createElement(ConquestProvider, { session, children: element })));
}

/** Clicks an element and lets what it started, and any dialog's exit, finish. */
async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("Nothing to click");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** Presses Escape and waits out a dialog's exit animation. */
async function escape(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await act(() => new Promise<void>((done) => setTimeout(done, 250)));
}

/** The dialog on top. */
const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);

/** The button reading `text` in the top dialog. */
const button = (text: string) => [...(dialog()?.querySelectorAll("button") ?? [])].find((node) => node.textContent?.trim() === text);

/** The top dialog's button labels. */
const buttons = () => [...(dialog()?.querySelectorAll("button") ?? [])].map((node) => node.textContent?.trim());

/** The names in the save list. */
const names = () => [...document.querySelectorAll(".sf-list .sv-name")].map((node) => node.textContent);

/** The row button of save `name`. */
const save = (name: string) =>
  [...document.querySelectorAll(".sf-list .sv-row")]
    .find((node) => node.querySelector(".sv-name")!.textContent === name)
    ?.querySelector(".sv-pick");

/** Opens `mode` over the preview session, returning it with every action it is sent and a close spy. */
async function files(mode: SaveFilesMode) {
  const session = await MockConquestSession.create();
  const sent: SaveAction[] = [];
  const real = session.saves.bind(session);
  vi.spyOn(session, "saves").mockImplementation(async (action) => {
    sent.push(action);
    return real(action);
  });
  const onClose = vi.fn();
  const onLoaded = vi.fn();
  await show(session, createElement(SaveFilesDialog, { mode, campaignName: "Outer Rim", turn: 8, onClose, onLoaded }));
  const changes = () => sent.filter((action) => action.type !== "list");
  return { session, changes, onClose, onLoaded };
}

describe("the Save dialog", () => {
  it("lists the saves and offers a name from the campaign and turn", async () => {
    await files("save");

    expect(names()).toEqual(["Before the Hoth assault", "New campaign - Turn 5", "New campaign - Turn 2"]);
    expect(dialog()!.querySelector<HTMLInputElement>('input[aria-label="New save name"]')!.value).toBe("Outer Rim - Turn 8");
  });

  it("makes a new save without asking, and offers a fresh name after", async () => {
    const { changes } = await files("save");

    await click(button("Save"));

    expect(changes()).toEqual([{ type: "create", name: "Outer Rim - Turn 8" }]);
    expect(names()[0]).toBe("Outer Rim - Turn 8");
    expect(dialog()!.querySelector<HTMLInputElement>("input")!.value).toBe("Outer Rim - Turn 8 (2)");
  });

  it("acts only on the selected save", async () => {
    await files("save");
    expect(buttons()).not.toContain("Override");

    await click(save("Before the Hoth assault"));

    expect(buttons()).toEqual(expect.arrayContaining(["Override", "Rename", "Delete"]));
    expect(buttons()).not.toContain("Load");
  });

  it("overrides only after a confirm, keeping a name the player chose", async () => {
    const { changes } = await files("save");
    await click(save("Before the Hoth assault"));
    await click(button("Override"));
    expect(dialog()!.textContent).toContain("Before the Hoth assault is replaced by the current game.");
    expect(changes()).toEqual([]);

    await click(button("Override"));

    expect(changes()).toEqual([{ type: "overwrite", saveId: "mock-c", name: "Before the Hoth assault" }]);
  });

  it("moves an overridden default name on to the current turn", async () => {
    const { changes } = await files("save");
    await click(save("New campaign - Turn 5"));
    await click(button("Override"));
    await click(button("Override"));

    expect(changes()).toEqual([{ type: "overwrite", saveId: "mock-b", name: "Outer Rim - Turn 8" }]);
  });

  it("deletes only after a confirm", async () => {
    const { changes } = await files("save");
    await click(save("New campaign - Turn 2"));
    await click(button("Delete"));
    await click(button("Cancel"));
    await act(() => new Promise<void>((done) => setTimeout(done, 250)));
    expect(changes()).toEqual([]);

    await click(button("Delete"));
    await click(button("Delete"));

    expect(changes()).toEqual([{ type: "delete", saveId: "mock-a" }]);
    expect(names()).not.toContain("New campaign - Turn 2");
  });

  it("shows what the server refused", async () => {
    const { session } = await files("save");
    vi.spyOn(session, "saves").mockResolvedValue({ isErr: true, error: "This campaign keeps at most 200 saves." } as never);

    await click(button("Save"));

    expect(document.querySelector('[role="alert"]')!.textContent).toBe("This campaign keeps at most 200 saves.");
  });

  it("closes the confirm on Escape, and only then itself", async () => {
    const { onClose } = await files("save");
    await click(save("Before the Hoth assault"));
    await click(button("Delete"));

    await escape();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();

    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the Load dialog", () => {
  it("has no way to make or override a save", async () => {
    await files("load");
    await click(save("Before the Hoth assault"));

    expect(dialog()!.querySelector("input")).toBeNull();
    expect(buttons()).toEqual(expect.arrayContaining(["Load", "Delete", "Back"]));
    expect(buttons()).not.toContain("Override");
    expect(buttons()).not.toContain("Save");
  });

  it("loads only after a confirm, then closes for good", async () => {
    const { changes, onClose, onLoaded } = await files("load");
    await click(save("Before the Hoth assault"));
    await click(button("Load"));
    expect(dialog()!.textContent).toContain("Load save?");
    expect(changes()).toEqual([]);

    await click(button("Load"));

    expect(changes()).toEqual([{ type: "load", saveId: "mock-c" }]);
    expect(onLoaded).toHaveBeenCalled();
    expect(onClose, "a loaded save went back to the pause menu").not.toHaveBeenCalled();
  });
});

/** Renders the map's HUD for a seat of a `play` campaign, host or not. */
async function hud(play: Play, isHost: boolean): Promise<void> {
  const fixture = await fixtureView("view-planning-seat0");
  const view: CampaignView = { ...fixture, hosting: { ...fixture.hosting, play }, you: { ...fixture.you!, isHost } };
  const port = new FakeWebSocketPort();
  const pending = ConquestSession.open({
    serverUrl: "http://127.0.0.1:9000/",
    matchID: "c",
    playerID: view.you!.id,
    credentials: "s",
    displayName: "D",
    sockets: port,
  });
  port.last.open();
  port.last.push({ type: "welcome", playerId: view.you!.id });
  port.last.push({ type: "snapshot", version: 3, view });
  const session = (await pending).unwrapOrElse((error) => {
    throw new Error(error);
  });
  const aggregate = aggregateOf(view);
  const meta = { role: isHost ? ("host" as const) : ("joiner" as const), joinCode: "", campaignName: "Outer Rim" };
  const map = createElement(GalaxyHud, {
    state: aggregate.galaxy,
    campaign: aggregate.campaign,
    shopEnabled: aggregate.shopEnabled,
    shop: aggregate.shop,
    election: aggregate.election,
    selectedId: null,
    onClearSelection: vi.fn(),
    tab: "fleet",
    onTab: vi.fn(),
    locked: false,
    commandLocked: false,
    battleLive: false,
  });
  await show(session, createElement(AppSessionProvider, { session, meta, onSessionEnded: () => {}, children: map }));
}

describe("the Escape menu", () => {
  it.each([
    ["singleplayer", true, ["Resume", "Save", "Load", "Settings", "Quit"]],
    ["coop", true, ["Resume", "Save", "Settings", "Quit"]],
    ["pvp", true, ["Resume", "Save", "Settings", "Quit"]],
    ["coop", false, ["Resume", "Settings", "Quit"]],
    ["pvp", false, ["Resume", "Settings", "Quit"]],
  ] as const)("in %s, host %s, offers %j", async (play, isHost, offered) => {
    await hud(play, isHost);

    await escape();

    expect(buttons()).toEqual(offered);
  });

  it("goes back to the map on Resume", async () => {
    await hud("singleplayer", true);
    await escape();

    await click(button("Resume"));
    await act(() => new Promise<void>((done) => setTimeout(done, 250)));

    expect(dialog()).toBeUndefined();
  });

  /** The pause menu's rows while it is the screen on top. */
  const menu = ["Resume", "Save", "Load", "Settings", "Quit"];

  it.each(["Save", "Load"])("goes back to the menu from %s, by Back or by Escape", async (label) => {
    await hud("singleplayer", true);
    await escape();

    await click(button(label));
    expect(dialog()!.textContent).toContain(`${label} game`);
    await click(button("Back"));
    await act(() => new Promise<void>((done) => setTimeout(done, 250)));
    expect(buttons()).toEqual(menu);

    await click(button(label));
    await escape();
    expect(buttons()).toEqual(menu);
  });

  it("goes back to the menu from Settings, by Back or by Escape", async () => {
    await hud("singleplayer", true);
    await escape();
    const settingsBack = () =>
      [...document.querySelectorAll<HTMLButtonElement>(".set-overlay button")].find((node) => node.textContent?.trim() === "Back");

    await click(button("Settings"));
    expect(dialog()).toBeUndefined();
    await click(settingsBack());
    expect(buttons()).toEqual(menu);

    await click(button("Settings"));
    await escape();
    expect(document.querySelector(".set-overlay")).toBeNull();
    expect(buttons()).toEqual(menu);
  });

  it("goes back to the menu when quitting is cancelled, and Escape there resumes", async () => {
    await hud("singleplayer", true);
    await escape();

    await click(button("Quit"));
    await click(button("Cancel"));
    await act(() => new Promise<void>((done) => setTimeout(done, 250)));
    expect(buttons()).toEqual(menu);

    await click(button("Quit"));
    await escape();
    expect(buttons()).toEqual(menu);

    await escape();
    expect(dialog()).toBeUndefined();
  });
});
