// @vitest-environment node
// JoinFlow against gc-master: a returning player gets their saved seat back, and a seat that left gives way to a new one.
import { afterEach, describe, expect, it } from "vitest";
import { E2eCampaign } from "../net/testing/E2eCampaign.js";
import { GcMaster } from "../net/testing/GcMaster.js";
import { JoinFlow } from "./JoinFlow.js";

describe.skipIf(!GcMaster.available())("JoinFlow (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("reopens this PC's seat when the player joins again with the code", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const joinCode = campaign.master.ready.joinCode;
    const first = await JoinFlow.instance.connect({ joinCode, displayName: "Wedge" });
    expect(first.isOk, first.isErr ? first.error : "").toBe(true);
    if (first.isErr) return;
    const seat = first.value.session.seat().playerID;
    first.value.session.dispose();

    const again = await JoinFlow.instance.connect({ joinCode, displayName: "Wedge" });
    expect(again.isOk, again.isErr ? again.error : "").toBe(true);
    if (again.isErr) return;
    expect(again.value.session.seat().playerID).toBe(seat);
    expect(again.value.session.getSnapshot().view?.players).toHaveLength(1);

    await again.value.session.commands.leave();
    again.value.session.dispose();
    const fresh = await JoinFlow.instance.connect({ joinCode, displayName: "Wedge" });
    expect(fresh.isOk, fresh.isErr ? fresh.error : "").toBe(true);
    if (fresh.isErr) return;
    expect(fresh.value.session.seat().playerID).not.toBe(seat);
    fresh.value.session.dispose();
  });
});
