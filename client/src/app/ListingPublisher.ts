// Keeps a public campaign's listing in step with its lobby: players, phase, and settings.
import type { ConquestSession } from "../net/ConquestSession.js";
import type { CampaignView } from "../net/wire/view.js";
import { CampaignListing, type Listing } from "./CampaignListing.js";

/** Shortest gap between two listing updates. */
const MIN_GAP_MS = 5_000;

/** Join details a listing carries that the campaign view does not. */
export type ListingIdentity = {
  matchID: string;
  fingerprint: string;
  password: boolean;
  /** Unix seconds when hosting began. */
  startedAt: number;
};

/** The listing a campaign view describes. */
export function listingFromView(view: CampaignView, identity: ListingIdentity): Listing {
  return {
    name: view.settings.name,
    // Singleplayer is never listed.
    play: view.hosting.play === "coop" ? "coop" : "pvp",
    factionA: view.factions.a.name,
    factionB: view.factions.b.name,
    planets: view.galaxy.planets.length,
    players: view.players.filter((player) => player.connected).length,
    // A co-op team fills one side, so only its seats are on offer.
    maxPlayers: view.hosting.play === "coop" ? Math.floor(view.settings.maxPlayers / 2) : view.settings.maxPlayers,
    startedAt: identity.startedAt,
    inProgress: view.phase !== "lobby",
    password: identity.password,
    matchID: identity.matchID,
    fingerprint: identity.fingerprint,
  };
}

/** Publishes the host's listing on start and whenever it changes, at most once per `MIN_GAP_MS`. */
export class ListingPublisher {
  private static _instance: ListingPublisher | undefined;
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = "";
  private lastAt = 0;

  private constructor() {}

  /** Shared publisher; one hosted campaign at a time. */
  static get instance(): ListingPublisher {
    ListingPublisher._instance ??= new ListingPublisher();
    return ListingPublisher._instance;
  }

  /** Lists `session`'s campaign and follows its changes until `stop`. */
  start(session: ConquestSession, identity: ListingIdentity): void {
    this.stop();
    const sync = () => {
      const view = session.getSnapshot().view;
      if (view) this.schedule(listingFromView(view, identity));
    };
    this.unsubscribe = session.subscribe(sync);
    sync();
  }

  /** Stops following and takes the campaign off the list. */
  stop(): void {
    const wasRunning = this.unsubscribe !== null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.last = "";
    if (wasRunning) void CampaignListing.instance.remove();
  }

  /** Publishes `listing` now, or after the gap, unless it matches the last one sent. */
  private schedule(listing: Listing): void {
    const key = JSON.stringify(listing);
    if (key === this.last) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, this.lastAt + MIN_GAP_MS - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.unsubscribe) return;
      this.last = key;
      this.lastAt = Date.now();
      void CampaignListing.instance.publish(listing).then((result) => {
        if (result.isErr) {
          console.warn(result.error);
          this.last = "";
        }
      });
    }, wait);
  }
}
