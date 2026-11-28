// Test helpers: Rust-generated fixture views mapped through the galaxy mappers.
import { EventLog } from "../../../net/EventLog.js";
import type { CampaignView } from "../../../net/wire/view.js";
import { WireFixtures } from "../../../net/wire/WireFixtures.js";
import { GalaxyAggregateMapper } from "../GalaxyAggregateMapper.js";
import type { GalaxyAggregateView, GalaxyViewState } from "../types.js";

/** Planning turn 2 as seat 0 (side A commander) sees it. */
export const PLANNING = "view-planning-seat0";

/** One fixture view by name. */
export function fixtureView(name: string = PLANNING): Promise<CampaignView> {
  return WireFixtures.instance.view(name);
}

/** Every mapped tab of a view at its own server time, with no events received. */
export function aggregateOf(view: CampaignView, events: EventLog = EventLog.empty()): GalaxyAggregateView {
  return GalaxyAggregateMapper.instance.map({ view, events, nowMs: view.serverTime });
}

/** The mapped galaxy state of a fixture. */
export async function fixtureGalaxy(name: string = PLANNING): Promise<GalaxyViewState> {
  return aggregateOf(await fixtureView(name)).galaxy;
}
