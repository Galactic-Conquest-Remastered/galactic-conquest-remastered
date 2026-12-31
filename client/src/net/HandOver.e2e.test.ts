// @vitest-environment node
// Hand-over through a real gc-master: the new commander takes office at once and keeps it across a restart.
import { afterEach, describe, expect, it } from "vitest";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster } from "./testing/GcMaster.js";

describe.skipIf(!GcMaster.available())("Commander hand-over (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("moves the office to the picked teammate and saves it", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const mate = await campaign.seat("Mate");
    await mate.commands.switchSide("a");
    expect((await host.commands.start()).isOk).toBe(true);
    await E2eCampaign.waitFor(() => host.getSnapshot().view?.you?.isCommander === true, "host in command");
    const mateId = mate.seat().playerID;

    const refused = await mate.commands.handOver(host.seat().playerID);
    const accepted = await host.commands.handOver(mateId);

    expect(refused.isErr && refused.error).toEqual({ kind: "rejected", reason: { code: "not-commander" } });
    expect(accepted.isOk).toBe(true);
    await E2eCampaign.waitFor(() => mate.getSnapshot().view?.you?.isCommander === true, "teammate in command");
    expect(mate.getSnapshot().view?.succession).toMatchObject({ previousName: "Host", successorName: "Mate", reason: "handover" });
    expect(joiner.getSnapshot().view?.commanders.a.player).toBe(mateId);

    const before = mate.getSnapshot().version;
    await campaign.master.restart();
    await E2eCampaign.waitFor(
      () => mate.getSnapshot().status === "connected" && mate.getSnapshot().version !== before,
      "teammate back on the restarted server",
      20_000,
    );
    expect(mate.getSnapshot().view?.you?.isCommander).toBe(true);
    expect(mate.getSnapshot().view?.succession?.reason).toBe("handover");
  });
});
