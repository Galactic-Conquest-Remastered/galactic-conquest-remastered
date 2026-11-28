// Resolves fixed or weighted battle links to a concrete Kyber (map, mode) pair using RNG.
import type { FixedBattleLink, NormalizedBattleLink, WeightedBattleOption } from "./schema.js";

/** Picks a battle map and mode from fixed or weighted normalized battle specs. */
export class ModeRoller {
  private static _instance: ModeRoller | undefined;

  private constructor() {}

  /** Shared battle-link roller instance. */
  static get instance(): ModeRoller {
    ModeRoller._instance ??= new ModeRoller();
    return ModeRoller._instance;
  }

  /** Picks one option from weighted candidates using cumulative weights. */
  resolveOptions(
    options: readonly WeightedBattleOption[],
    random: { Number(): number },
  ): WeightedBattleOption {
    if (options.length === 0) {
      throw new Error("Battle link has no options to roll");
    }
    if (options.length === 1) {
      return options[0]!;
    }
    const total = options.reduce((sum, entry) => sum + entry.weight, 0);
    if (total <= 0) {
      throw new Error("Weighted battle options have non-positive total weight");
    }
    let threshold = random.Number() * total;
    for (const option of options) {
      threshold -= option.weight;
      if (threshold < 0) {
        return option;
      }
    }
    return options[options.length - 1] ?? options[0]!;
  }

  /** Returns the (map, mode) pair for a normalized battle link. */
  resolve(
    spec: NormalizedBattleLink,
    random: { Number(): number },
  ): FixedBattleLink {
    if (spec.kind === "fixed") {
      return spec;
    }
    const chosen = this.resolveOptions(spec.options, random);
    return {
      kind: "fixed",
      map: chosen.map,
      mode: chosen.mode,
      mapName: chosen.mapName,
      modeName: chosen.modeName,
    };
  }
}
