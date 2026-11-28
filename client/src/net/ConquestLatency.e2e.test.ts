// @vitest-environment node
// Latency against gc-master: a host command is acked, and reaches a second seat's view, well under half a second.
import { afterEach, describe, expect, it } from "vitest";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster } from "./testing/GcMaster.js";

/** Most time a local round trip may take before the HUD would feel laggy. */
const BUDGET_MS = 500;

describe.skipIf(!GcMaster.available())("Conquest command latency (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("acks a command and updates another seat within budget", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const started = performance.now();
    const renamed = await host.commands.editSettings({ name: "Fast campaign" });
    const acked = performance.now() - started;
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.settings.name === "Fast campaign", "joiner view", BUDGET_MS);
    const seen = performance.now() - started;
    expect(renamed.isOk).toBe(true);
    expect(acked).toBeLessThan(BUDGET_MS);
    expect(seen).toBeLessThan(BUDGET_MS);
  });

  it("measures a ping round trip on an idle loopback link", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const host = await campaign.seat("Host");
    await E2eCampaign.waitFor(() => host.getSnapshot().localConnection?.rttMs != null, "first pong", 5_000);
    expect(host.getSnapshot().localConnection).toMatchObject({ status: "good" });
    expect(host.getSnapshot().localConnection!.rttMs!).toBeLessThan(BUDGET_MS);
  });
});
