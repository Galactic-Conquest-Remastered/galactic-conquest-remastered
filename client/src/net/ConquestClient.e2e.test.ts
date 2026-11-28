// @vitest-environment node
// Real gc-master + real client net classes: host login, joiner, start, orders, shop, and host leave.
import { afterEach, describe, expect, it } from "vitest";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster } from "./testing/GcMaster.js";

describe.skipIf(!GcMaster.available())("Conquest client e2e (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("runs host and joiner from lobby through a turn's commands", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start({ gameplay: { startingUnits: 6 } });
    expect(await campaign.api.health()).toBe(true);
    const { host, joiner } = await campaign.hostAndJoiner();
    await E2eCampaign.waitFor(
      () => host.getSnapshot().view?.players.every((player) => player.connected && player.side) === true,
      "both seated and connected",
    );

    const started = await host.commands.start();
    expect(started.isOk, JSON.stringify(started)).toBe(true);
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.phase === "planning", "joiner sees planning");
    expect(host.getSnapshot().events.entries.some((entry) => entry.event.type === "campaignStarted")).toBe(true);

    const view = host.getSnapshot().view!;
    const ship = view.fleets.a.ships[0]!;
    const to = view.galaxy.lanes.flatMap(([a, b]) => (a === ship.planet ? [b] : b === ship.planet ? [a] : []))[0]!;
    expect((await host.commands.setOrder(ship.id, to)).isOk).toBe(true);
    expect(host.getSnapshot().view?.fleets.a.ships[0]?.order).toBe(to);
    await E2eCampaign.waitFor(() => (joiner.getSnapshot().version ?? 0) >= host.getSnapshot().version, "joiner caught up");
    expect(joiner.getSnapshot().view?.fleets.a.ships[0]?.order).toBeNull();

    const upgrade = view.shop!.items.find((item) => item.kind === "upgrade")!;
    expect((await host.commands.buyItem(upgrade.id)).isOk).toBe(true);
    expect(host.getSnapshot().events.entries.some((entry) => entry.event.type === "itemBought")).toBe(true);
    expect(joiner.getSnapshot().events.entries.some((entry) => entry.event.type === "itemBought")).toBe(false);
  });

  it("ends the campaign for everyone when the local host leaves", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const { matchID, playerID, credentials } = host.seat();
    const left = await campaign.api.hostLeave(matchID, { playerID, credentials });
    expect(left.isOk).toBe(true);
    await E2eCampaign.waitFor(() => joiner.getSnapshot().closedReason === "ended", "joiner told the campaign ended");
    expect(joiner.getSnapshot().view?.ended?.by).toBe("Host");
  });
});
