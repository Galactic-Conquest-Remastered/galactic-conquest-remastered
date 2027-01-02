// Combines the galaxy, shop, election, and campaign mappers over one CampaignView.
import type { EventLog } from "../../net/EventLog.js";
import type { CampaignView } from "../../net/wire/view.js";
import { CampaignViewMapper } from "./CampaignViewMapper.js";
import { ElectionViewMapper } from "./ElectionViewMapper.js";
import { GalaxyViewMapper } from "./GalaxyViewMapper.js";
import { shopRuns } from "./PlanetBonuses.js";
import { ShopViewMapper } from "./ShopViewMapper.js";
import type { GalaxyAggregateView } from "./types.js";

export type AggregateViewContext = {
  view: CampaignView;
  events: EventLog;
  /** Server-clock now, for countdowns. */
  nowMs: number;
};

/** Builds the full galaxy overlay view model. */
export class GalaxyAggregateMapper {
  private static _instance: GalaxyAggregateMapper | undefined;

  private constructor() {}

  /** Shared aggregate mapper. */
  static get instance(): GalaxyAggregateMapper {
    GalaxyAggregateMapper._instance ??= new GalaxyAggregateMapper();
    return GalaxyAggregateMapper._instance;
  }

  /** Maps all galaxy HUD tabs for the view's viewer. */
  map(context: AggregateViewContext): GalaxyAggregateView {
    const { view, events, nowMs } = context;
    const side = view.you?.side ?? null;
    return {
      galaxy: GalaxyViewMapper.instance.map(context),
      shopEnabled: shopRuns(view.settings),
      shop: view.shop ? ShopViewMapper.instance.map(view.shop, events) : null,
      election: side && view.election ? ElectionViewMapper.instance.map(view.election, side, nowMs) : null,
      campaign: CampaignViewMapper.instance.map(view),
    };
  }
}
