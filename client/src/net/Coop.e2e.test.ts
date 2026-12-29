// @vitest-environment node
// Co-op against gc-master: one team of people on one side, the AI on the other, and who may move, start and surrender.
import { tmpdir } from "node:os";
import { join } from "node:path";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import { afterEach, describe, expect, it } from "vitest";
import { HostLaunchConfigBuilder } from "../app/HostLaunchConfigBuilder.js";
import { ConquestApi } from "./ConquestApi.js";
import type { ConquestSession } from "./ConquestSession.js";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster, TEST_GALAXIES_DIR } from "./testing/GcMaster.js";
import { humanMove } from "./testing/SingleplayerCampaign.js";
import type { CampaignView } from "./wire/view.js";

/** Most turns the team attacks before a battle must have started. */
const MAX_TURNS = 20;

/** The launch config the app builds for a co-op campaign, with Kyber off so a battle waits for its result. */
function coopConfig(): Record<string, unknown> {
  const config = HostLaunchConfigBuilder.instance.build({
    draft: { ...shippedDefaults, name: "Co-op", galaxyId: "classic", expandedMaps: false, maxPlayers: 4 } as never,
    bootstrapToken: "client-e2e-bootstrap-token-ok!!",
    play: "coop",
  });
  return {
    ...config,
    galaxies: { userDir: TEST_GALAXIES_DIR },
    factions: { userDir: join(tmpdir(), "gc-no-factions") },
    kyber: { ...config.kyber, enabled: false },
  };
}

/** A session's current view; throws when it has none. */
function viewOf(session: ConquestSession): CampaignView {
  const view = session.getSnapshot().view;
  if (!view) throw new Error("The session has no campaign view");
  return view;
}

/** The side each named seat is on, as `session` sees it. */
function sides(session: ConquestSession): Record<string, string | null> {
  return Object.fromEntries(viewOf(session).players.map((player) => [player.name, player.side]));
}

/** The reject code of a command that had to be refused. */
async function refusal(task: PromiseLike<{ isErr: boolean; error?: unknown }>): Promise<string> {
  const result = await task;
  const error = result.error as { kind: string; reason?: { code: string } } | undefined;
  if (!result.isErr || error?.kind !== "rejected") throw new Error(`Expected a refusal, got ${JSON.stringify(error ?? "an ack")}`);
  return error.reason!.code;
}

/** The host attacks, turn after turn, until a battle waits for its result. */
async function fightABattle(host: ConquestSession): Promise<void> {
  for (let step = 0; step < MAX_TURNS && viewOf(host).phase === "planning"; step++) {
    const turn = viewOf(host).turn;
    const move = humanMove(viewOf(host));
    if (move) await host.commands.setOrder(move.ship, move.to);
    await host.commands.confirmTurn();
    await E2eCampaign.waitFor(() => viewOf(host).phase !== "planning" || viewOf(host).turn > turn, `turn ${turn} to resolve`, 30_000);
  }
  expect(viewOf(host).phase).toBe("battle");
}

describe.skipIf(!GcMaster.available())("Co-op (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  // Starts a co-op server and seats a logged-in host.
  async function hosted(): Promise<ConquestSession> {
    const config = coopConfig();
    campaign = await E2eCampaign.start({}, config);
    const host = await campaign.seat("Host");
    await campaign.becomeHost(host);
    return host;
  }

  it("seats everyone on one side, which only the host moves and the AI side never takes", { timeout: 60_000 }, async () => {
    const host = await hosted();
    const friend = await campaign!.seat("Friend");
    await E2eCampaign.waitFor(() => viewOf(host).players.length === 2, "the friend in the host's view");
    expect(viewOf(host).hosting.play).toBe("coop");
    expect(sides(host)).toEqual({ Host: "a", Friend: "a" });

    expect(await refusal(friend.commands.switchSide("b"))).toBe("ai-side");
    expect(await refusal(host.commands.assignSide(viewOf(friend).you!.id, "b"))).toBe("ai-side");
    expect((await friend.commands.setCoopSide("b")).isErr, "only the host moves the team").toBe(true);
    expect(sides(host)).toEqual({ Host: "a", Friend: "a" });

    expect((await host.commands.setCoopSide("b")).isOk).toBe(true);
    await E2eCampaign.waitFor(() => viewOf(friend).coopSide === "b", "the team on side B");
    expect(sides(friend)).toEqual({ Host: "b", Friend: "b" });
  });

  it("tells the join screen the mode and the size of the one team", { timeout: 60_000 }, async () => {
    await hosted();
    const info = await ConquestApi.forOrigin(campaign!.master.origin).info(campaign!.master.ready.matchID);
    if (info.isErr) throw new Error(info.error.error.message);
    expect(info.value).toMatchObject({ play: "coop", max: 2 });
  });

  it("starts with the host alone and seats a late friend beside them", { timeout: 60_000 }, async () => {
    const host = await hosted();
    expect((await host.commands.start()).isOk).toBe(true);
    await E2eCampaign.waitFor(() => viewOf(host).phase === "planning", "planning");
    const friend = await campaign!.seat("Late");
    await E2eCampaign.waitFor(() => viewOf(friend).players.length === 2, "the late friend's view");
    expect(sides(friend)).toEqual({ Host: "a", Late: "a" });
  });

  it("lets the commander surrender only while nobody else is in the match", { timeout: 120_000 }, async () => {
    const host = await hosted();
    const friend = await campaign!.seat("Friend");
    expect((await host.commands.start()).isOk).toBe(true);
    await E2eCampaign.waitFor(() => viewOf(host).phase === "planning", "planning");
    await fightABattle(host);
    const fought = viewOf(host).battle.historyCount;

    expect(await refusal(host.commands.surrender())).toBe("not-alone");
    const friendId = viewOf(friend).you!.id;
    friend.dispose();
    await E2eCampaign.waitFor(() => viewOf(host).players.find((player) => player.id === friendId)?.connected === false, "the friend gone");
    const surrendered = await host.commands.surrender();
    expect(surrendered.isOk, JSON.stringify(surrendered.isErr && surrendered.error)).toBe(true);
    await E2eCampaign.waitFor(() => viewOf(host).battle.historyCount > fought, "the surrendered battle to settle");
    expect(viewOf(host).battle.winner, "the AI takes a surrendered battle").toBe("b");
  });
});
