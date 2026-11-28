// Pure win/loss credit math shared by the server and client preview.
import { Economy } from "./economy.js";
import type { GameplayConfig } from "./schema.js";

/** Planet multipliers plus owned bonus percents for one battle payout. */
export type BattlePayoutInput = {
  winMultiplier: number;
  lossMultiplier: number;
  winnerBonusPercent: number;
  loserBonusPercent: number;
  gameplay: GameplayConfig;
  winnerFactions?: { own: string; enemy: string };
  loserFactions?: { own: string; enemy: string };
};

/** Win/loss bases and bonus-adjusted winner/loser totals, each rounded once from exact inputs. */
export type BattlePayoutResult = {
  win: number;
  loss: number;
  winner: number;
  loser: number;
};

/** Planet battle credits from multipliers, then bonus percents of that payout. */
export class BattlePayout {
  private static _instance: BattlePayout | undefined;

  private constructor() {}

  /** Shared payout helper. */
  static get instance(): BattlePayout {
    BattlePayout._instance ??= new BattlePayout();
    return BattlePayout._instance;
  }

  /** Win/loss bases, and totals with bonus percents applied before the single rounding. */
  compute(input: BattlePayoutInput): BattlePayoutResult {
    const { gameplay, winnerFactions, loserFactions } = input;
    const winUnits = Economy.instance.winRewardUnits(
      gameplay,
      winnerFactions?.own,
      winnerFactions?.enemy,
    );
    const lossUnits = Economy.instance.lossRewardUnits(
      gameplay,
      loserFactions?.own,
      loserFactions?.enemy,
    );
    // Exact unit amounts; each credit total below is rounded once from these.
    const winExact = winUnits * input.winMultiplier;
    const lossExact = lossUnits * input.lossMultiplier;
    const winBonus = 1 + Math.max(0, input.winnerBonusPercent) / 100;
    const lossBonus = 1 + Math.max(0, input.loserBonusPercent) / 100;
    return {
      win: Economy.instance.round(winExact, gameplay),
      loss: Economy.instance.round(lossExact, gameplay),
      winner: Economy.instance.round(winExact * winBonus, gameplay),
      loser: Economy.instance.round(lossExact * lossBonus, gameplay),
    };
  }
}
