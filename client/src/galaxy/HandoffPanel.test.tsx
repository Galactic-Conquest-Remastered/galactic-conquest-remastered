// Handoff checks: who may hand over, the confirm, the sent command, and the notice held until focus.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import type { CampaignView } from "../net/wire/view.js";
import { CommandPanel } from "./CommandPanel.js";
import { CommanderSuccessionNotice } from "./CommanderSuccessionNotice.js";
import { HandoffPanel } from "./HandoffPanel.js";
import { useSeenFocused } from "./hud/useSeenFocused.js";
import { aggregateOf, fixtureView } from "./model/testing/fixtureViews.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const appFocus = vi.hoisted(() => ({ focused: false }));
vi.mock("../ui/appFocus", () => ({ useAppFocused: () => appFocus.focused }));

/** Opens a ConquestSession backed by `view` over a fake socket. */
async function openSession(view: CampaignView) {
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
  return { session, port };
}

describe("Commander hand-over", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    SessionStore.instance.clear();
    appFocus.focused = false;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  /** Renders `element` inside a session over the `name` fixture. */
  async function renderOver(name: string, element: (view: CampaignView) => ReactElement) {
    const view = await fixtureView(name);
    const { session, port } = await openSession(view);
    await act(async () => {
      root.render(createElement(ConquestProvider, { session, children: element(view) }));
    });
    return { session, port };
  }

  /** The Handoff subtab for the viewer of `view`. */
  function handoff(view: CampaignView): ReactElement {
    const election = aggregateOf(view).election!;
    return createElement(HandoffPanel, { election, isCommander: view.you!.isCommander, campaignOver: false });
  }

  /** The button labelled `label`, in the card or in the dialog. */
  function button(label: string): HTMLButtonElement {
    const found = [...document.body.querySelectorAll("button")].find((each) => each.textContent?.trim() === label);
    if (!found) throw new Error(`no button labelled ${label}`);
    return found;
  }

  it("locks the card for a teammate", async () => {
    const { session } = await renderOver("view-planning-seat2", handoff);

    expect(host.querySelector(".gx-elec-note")?.textContent).toBe("Only the commander can hand over command");
    expect(button("Hand over command").disabled).toBe(true);
    session.dispose();
  });

  it("sends the hand-over only after the commander picks a teammate and confirms", async () => {
    const firstSuccessor = (view: CampaignView) => view.election!.successors[0]!.id;
    let view!: CampaignView;
    const { session, port } = await renderOver("view-planning-seat0", (loaded) => handoff((view = loaded)));
    const sent = () => port.last.sentOf("command").map((message) => message.command);
    expect(button("Hand over command").disabled).toBe(true);

    await act(async () => host.querySelector<HTMLButtonElement>('[role="option"]')!.click());
    await act(async () => button("Hand over command").click());
    expect(sent()).toHaveLength(0);
    await act(async () => button("Hand over").click());

    expect(sent()).toEqual([{ type: "handOver", successor: firstSuccessor(view) }]);
    session.dispose();
  });

  it("shows Handoff and dims Elections while a battle is on", async () => {
    const { session } = await renderOver("view-battle", (view) =>
      createElement(CommandPanel, {
        election: aggregateOf(view).election!,
        subtab: "elections",
        onSubtab: vi.fn(),
        electionsLocked: true,
        campaignOver: false,
        canCallElection: false,
        isCommander: view.you!.isCommander,
        turn: view.turn,
        turnSecondsLeft: 0,
      }),
    );

    expect(button("Elections").disabled).toBe(true);
    expect(button("Handoff").getAttribute("aria-selected")).toBe("true");
    session.dispose();
  });

  it("holds the notice until the window has been focused, then keeps it", async () => {
    const view = await fixtureView("view-handover");
    const succession = aggregateOf(view).galaxy.commanderSuccession!;
    function Held() {
      const seen = useSeenFocused(succession.key);
      return seen ? createElement(CommanderSuccessionNotice, { succession, onDismiss: vi.fn() }) : null;
    }
    const render = () => act(async () => root.render(createElement(Held)));

    await render();
    expect(host.textContent).toBe("");
    appFocus.focused = true;
    await render();
    appFocus.focused = false;
    await render();

    expect(host.textContent).toContain("You were selected as commander");
    expect(host.textContent).toContain(`${succession.previousName} handed over command.`);
  });

  it("expires the notice after five seconds of focus, counting none of the time away", async () => {
    vi.useFakeTimers();
    const view = await fixtureView("view-handover");
    const succession = aggregateOf(view).galaxy.commanderSuccession!;
    const dismissed = vi.fn();
    const render = () => act(async () => root.render(createElement(CommanderSuccessionNotice, { succession, onDismiss: dismissed })));
    const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

    appFocus.focused = false;
    await render();
    await wait(60_000);
    expect(dismissed).not.toHaveBeenCalled();
    appFocus.focused = true;
    await render();
    await wait(4_999);
    expect(dismissed).not.toHaveBeenCalled();
    await wait(1);
    expect(dismissed).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
