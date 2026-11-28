// Galaxy panel checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import type { CampaignView } from "../net/wire/view.js";
import { ElectionPanel } from "./ElectionPanel.js";
import { aggregateOf, fixtureView } from "./model/testing/fixtureViews.js";
import { ShopPanel } from "./ShopPanel.js";
import { BfDialog } from "../ui/BfDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A session over a fake socket, accepted with `view`. */
async function openSession(view: CampaignView) {
  const port = new FakeWebSocketPort();
  const pending = ConquestSession.open({ serverUrl: "http://127.0.0.1:9000/", matchID: "c", playerID: view.you?.id ?? "0", credentials: "s", displayName: "D", sockets: port });
  port.last.open();
  port.last.push({ type: "welcome", playerId: view.you?.id ?? "0" });
  port.last.push({ type: "snapshot", version: 3, view });
  const session = (await pending).unwrapOrElse((error) => {
    throw new Error(error);
  });
  return { session, port };
}

describe("review: galaxy panels", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    SessionStore.instance.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  /** Renders `child` inside a provider for `session`. */
  function render(session: ConquestSession, child: ReactElement) {
    return act(async () => root.render(createElement(ConquestProvider, { session, children: child })));
  }

  it("keeps the player's ballot pick when a new snapshot arrives before they vote", async () => {
    const view = await fixtureView("view-ballot");
    const { session } = await openSession(view);
    const election = aggregateOf(view).election!;
    const props = (state: typeof election) => ({ election: state, canCallElection: false, turn: view.turn, turnSecondsLeft: 60 });
    await render(session, createElement(ElectionPanel, props(election)));
    const options = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const other = options.find((option) => option.getAttribute("aria-selected") !== "true");
    expect(other, "fixture needs two candidates").toBeDefined();
    await act(async () => other!.click());
    const picked = other!.textContent;
    await render(session, createElement(ElectionPanel, props(structuredClone(election))));
    const selected = host.querySelector('[role="option"][aria-selected="true"]');
    expect(selected?.textContent, "a teammate's vote reset the player's pick").toBe(picked);
    session.dispose();
  });

  it("never draws the ballot clock bar wider than its track", async () => {
    const view = await fixtureView("view-ballot");
    const { session } = await openSession(view);
    const election = aggregateOf(view).election!;
    const skewed = { ...election, ballotEndsAtMs: election.ballotEndsAtMs + 10 * 60_000, ballotSecondsLeft: election.ballotSecondsLeft + 600 };
    await render(session, createElement(ElectionPanel, { election: skewed, canCallElection: false, turn: view.turn, turnSecondsLeft: 60 }));
    const bar = host.querySelector<HTMLElement>(".gx-elec-tl > i");
    expect(parseFloat(bar?.style.width ?? "0"), "the ballot bar overflowed its track").toBeLessThanOrEqual(100);
    session.dispose();
  });

  it("leaves Escape and the arrow keys to a text field typed in over the shop", async () => {
    const view = await fixtureView("view-planning-seat3");
    const { session } = await openSession(view);
    const aggregate = aggregateOf(view);
    const onBack = vi.fn();
    await render(session, createElement(ShopPanel, { shop: aggregate.shop!, galaxy: aggregate.galaxy, onBack }));
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const arrow = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      input.dispatchEvent(arrow);
      input.dispatchEvent(escape);
    });
    input.remove();
    expect(arrow.defaultPrevented, "the shop swallowed an arrow key typed in chat").toBe(false);
    expect(onBack, "Escape in chat closed the shop").not.toHaveBeenCalled();
    session.dispose();
  });

  it("stops Escape from reaching other capture-phase window listeners while BfDialog is open", async () => {
    const onCancel = vi.fn();
    const otherListener = vi.fn();
    await act(async () => {
      root.render(createElement(BfDialog, { aur: "Test", title: "Confirm", onCancel, children: "Body" }));
    });
    window.addEventListener("keydown", otherListener, true);
    try {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(otherListener, "BfDialog let Escape fall through to another window capture listener").not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", otherListener, true);
    }
  });
});
