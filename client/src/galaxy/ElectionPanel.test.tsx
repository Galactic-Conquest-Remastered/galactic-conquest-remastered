// ElectionPanel and ElectionCallNotice checks: commanders have Call election and Stand disabled.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import type { CampaignView } from "../net/wire/view.js";
import { ElectionCallNotice } from "./ElectionCallNotice.js";
import { ElectionPanel } from "./ElectionPanel.js";
import { GalaxyHud } from "./GalaxyHud.js";
import { aggregateOf, fixtureView } from "./model/testing/fixtureViews.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Opens a ConquestSession backed by `view` over a fake socket. */
async function openSession(view: CampaignView) {
  const port = new FakeWebSocketPort();
  const pending = ConquestSession.open({
    serverUrl: "http://127.0.0.1:9000/",
    matchID: "c",
    playerID: view.you?.id ?? "0",
    credentials: "s",
    displayName: "D",
    sockets: port,
  });
  port.last.open();
  port.last.push({ type: "welcome", playerId: view.you?.id ?? "0" });
  port.last.push({ type: "snapshot", version: 3, view });
  const session = (await pending).unwrapOrElse((error) => {
    throw new Error(error);
  });
  return { session, port };
}

describe("Election commander gating", () => {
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

  it("disables Call election for a commander and enables it for a teammate", async () => {
    const view = await fixtureView("view-planning-seat2");
    const { session } = await openSession(view);
    const election = aggregateOf(view).election!;

    await act(async () => {
      root.render(
        createElement(ConquestProvider, {
          session,
          children: createElement(ElectionPanel, {
            election,
            canCallElection: false,
            isCommander: true,
            turn: view.turn,
            turnSecondsLeft: 60,
          }),
        }),
      );
    });
    const callBtn = host.querySelector<HTMLButtonElement>(".gx-elec-act")!;
    expect(callBtn.textContent?.trim()).toBe("Call election");
    expect(callBtn.disabled).toBe(true);
    expect(host.querySelector(".gx-elec-note")?.textContent).toBe("Commanders cannot call elections");

    await act(async () => {
      root.render(
        createElement(ConquestProvider, {
          session,
          children: createElement(ElectionPanel, {
            election,
            canCallElection: true,
            isCommander: false,
            turn: view.turn,
            turnSecondsLeft: 60,
          }),
        }),
      );
    });
    expect(host.querySelector<HTMLButtonElement>(".gx-elec-act")!.disabled).toBe(false);
    session.dispose();
  });

  it("disables Stand on the petition panel and left-edge notice for a commander", async () => {
    const view = await fixtureView("view-petition");
    const { session } = await openSession(view);
    const election = aggregateOf(view).election!;

    await act(async () => {
      root.render(
        createElement(ConquestProvider, {
          session,
          children: createElement(ElectionPanel, {
            election,
            canCallElection: false,
            isCommander: true,
            turn: view.turn,
            turnSecondsLeft: 60,
          }),
        }),
      );
    });
    const panelStand = host.querySelector<HTMLButtonElement>(".gx-elec-act")!;
    expect(panelStand.textContent?.trim()).toBe("Stand");
    expect(panelStand.disabled).toBe(true);

    const onStand = vi.fn();
    await act(async () => {
      root.render(
        createElement(ElectionCallNotice, {
          standing: 1,
          needed: 2,
          disabled: true,
          onStand,
          onDismiss: vi.fn(),
        }),
      );
    });
    const noticeStand = host.querySelector<HTMLButtonElement>(".gx-ecn-btn")!;
    expect(noticeStand.textContent?.trim()).toBe("Stand");
    expect(noticeStand.disabled).toBe(true);
    await act(async () => noticeStand.click());
    expect(onStand).not.toHaveBeenCalled();

    session.dispose();
  });

  it("disables Vote on the ballot for a commander", async () => {
    const view = await fixtureView("view-ballot");
    const { session } = await openSession(view);
    const election = aggregateOf(view).election!;

    await act(async () => {
      root.render(
        createElement(ConquestProvider, {
          session,
          children: createElement(ElectionPanel, {
            election,
            canCallElection: false,
            isCommander: true,
            turn: view.turn,
            turnSecondsLeft: 60,
          }),
        }),
      );
    });
    const vote = host.querySelector<HTMLButtonElement>(".gx-elec-acts .gx-elec-act")!;
    expect(vote.textContent?.trim()).toMatch(/^Vote/);
    expect(vote.disabled).toBe(true);
    session.dispose();
  });

  it("wires commander status from GalaxyHud to ElectionPanel for seat 0", async () => {
    const view = await fixtureView("view-planning-seat0");
    const { session } = await openSession(view);
    const aggregate = aggregateOf(view);

    await act(async () => {
      root.render(
        createElement(ConquestProvider, {
          session,
          children: createElement(GalaxyHud, {
            state: aggregate.galaxy,
            campaign: aggregate.campaign,
            shopEnabled: aggregate.shopEnabled,
            shop: aggregate.shop,
            election: aggregate.election,
            selectedId: null,
            onClearSelection: vi.fn(),
            tab: "command",
            onTab: vi.fn(),
            locked: false,
            commandLocked: false,
            battleLive: false,
          }),
        }),
      );
    });
    expect(host.querySelector<HTMLButtonElement>(".gx-elec-act")!.disabled).toBe(true);
    expect(host.querySelector(".gx-elec-note")?.textContent).toBe("Commanders cannot call elections");
    session.dispose();
  });
});
