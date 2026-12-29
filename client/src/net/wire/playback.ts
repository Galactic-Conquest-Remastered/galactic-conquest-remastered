// Animation timing shared with the server's battle wait (mirrors gc-protocol playback.rs).
import type { CampaignEvent } from "./events.js";

/** Ship turn, hyperspace entry, lane bolt, and exit per move. */
export const MOTION_MS_PER_MOVE = 3000;
/** Wind-up before a jump (camera settles, hull charges). */
export const MOTION_MS_WINDUP = 1200;
/** Pre-jump orbit out to the lane and the turn onto it. */
export const MOTION_MS_PRE_JUMP = 5000;
/** Post-jump turn and orbit to the parking spot. */
export const MOTION_MS_ARRIVAL = 4500;
/** Focus on a newly revealed purchased ship. */
export const MOTION_MS_PER_PURCHASE = 1650;
/** One ship explosion. */
export const MOTION_MS_PER_DESTROY = 1400;
/** A respawned ship's focus and fade-in. */
export const MOTION_MS_PER_REGEN = 1550;
/** A focus on a ship still waiting to respawn. */
export const MOTION_MS_PER_WAITING = 1650;
/** A comeback bonus's focus on the loser's ship; one shown on a respawn plays inside that respawn's beat. */
export const MOTION_MS_PER_COMEBACK = 1650;
/** One planet's color transition. */
export const MOTION_MS_PER_CAPTURE = 1300;
/** Pad after the last animation before battle UI may start. */
export const MOTION_PAD_MS = 300;

/** Computes the playback budget the server sends with each events frame. */
export class Playback {
  private static _instance: Playback | undefined;

  private constructor() {}

  /** Shared playback calculator. */
  static get instance(): Playback {
    Playback._instance ??= new Playback();
    return Playback._instance;
  }

  /** Animation time for `events` plus `revealedPurchases` ships; 0 when idle. */
  ms(events: readonly CampaignEvent[], revealedPurchases = 0): number {
    const animated =
      events.reduce((sum, event) => sum + this.eventMs(event), 0) + revealedPurchases * MOTION_MS_PER_PURCHASE;
    return animated === 0 ? 0 : animated + MOTION_PAD_MS;
  }

  /** Animation time of one event. */
  private eventMs(event: CampaignEvent): number {
    switch (event.type) {
      case "shipMoved":
        return MOTION_MS_PER_MOVE + MOTION_MS_WINDUP + MOTION_MS_PRE_JUMP + MOTION_MS_ARRIVAL;
      case "shipDestroyed":
        return MOTION_MS_PER_DESTROY;
      case "planetCaptured":
        return MOTION_MS_PER_CAPTURE;
      case "shipRespawned":
        return MOTION_MS_PER_REGEN;
      case "shipRespawning":
        return event.planet === null ? 0 : MOTION_MS_PER_WAITING;
      case "comebackGained":
        return event.ship === null ? 0 : MOTION_MS_PER_COMEBACK;
      default:
        return 0;
    }
  }
}
