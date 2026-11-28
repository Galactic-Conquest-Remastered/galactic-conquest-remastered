// Pure guards for shop voting and commander instant purchasing.
import type { TurnPhase } from "../model/types.js";
import type { LocalPlayerView } from "../../net/ConquestSessionStore.js";

export type ShopActionCheck = { ok: true } | { ok: false; reason: string };

/** Decides whether shop vote/buy moves are enabled for the local seat. */
export class ShopAffordability {
  private static _instance: ShopAffordability | undefined;

  private constructor() {}

  /** Shared shop guard helper. */
  static get instance(): ShopAffordability {
    ShopAffordability._instance ??= new ShopAffordability();
    return ShopAffordability._instance;
  }

  /** Non-commander `castShopVote` guard during planning. */
  canVote(args: {
    phase: TurnPhase;
    localPlayer: LocalPlayerView | undefined;
    isCommander: boolean;
    lockPlanet?: string;
    finished?: boolean;
  }): ShopActionCheck {
    const player = args.localPlayer;
    if (!player || player.role !== "player" || !player.side) {
      return { ok: false, reason: "Observers cannot vote in the shop." };
    }
    if (args.isCommander) {
      return { ok: false, reason: "Commander buys directly instead of voting." };
    }
    if (args.phase !== "planning") {
      return { ok: false, reason: "Shop voting is only available during planning." };
    }
    if (args.lockPlanet) {
      return { ok: false, reason: `Conquer ${args.lockPlanet} to unlock this.` };
    }
    if (args.finished) {
      return { ok: false, reason: "Already purchased." };
    }
    return { ok: true };
  }

  /** Commander `buyShopItem` guard from the side team treasury. */
  canBuy(args: {
    phase: TurnPhase;
    localPlayer: LocalPlayerView | undefined;
    isCommander: boolean;
    teamCredits: number;
    price: number;
    lockPlanet?: string;
    finished?: boolean;
  }): ShopActionCheck {
    const player = args.localPlayer;
    if (!player || player.role !== "player" || !player.side) {
      return { ok: false, reason: "Observers cannot purchase from the shop." };
    }
    if (!args.isCommander) {
      return { ok: false, reason: "Only the side commander can buy from the shop." };
    }
    if (args.phase !== "planning") {
      return { ok: false, reason: "Shop purchases are only available during planning." };
    }
    if (args.lockPlanet) {
      return { ok: false, reason: `Conquer ${args.lockPlanet} to unlock this.` };
    }
    if (args.finished) {
      return { ok: false, reason: "Already purchased." };
    }
    if (args.teamCredits < args.price) {
      return { ok: false, reason: "Not enough credits in team treasury." };
    }
    return { ok: true };
  }
}
