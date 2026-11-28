// Computes lobby-scaled shop spawn pack sizes (base + per player formula) from effective per-side player counts.
import { MAX_PACK, type GameplayConfig, type PackFormula } from "./schema.js";
import { SpawnModes } from "./spawn.js";

type PackPlayerLike = {
  side: "a" | "b" | null;
  role: "player" | "observer";
};

type PackGameStateLike = {
  players: Record<string, PackPlayerLike>;
  turn?: { packPlayersPerSide?: number };
};

/** Resolves effective players per side (ceil average of humans; bots never count) and count-mode shop pack sizes. */
export class PackScaling {
  private static _instance: PackScaling | undefined;

  private constructor() {}

  /** Shared pack-scaling helper instance. */
  static get instance(): PackScaling {
    PackScaling._instance ??= new PackScaling();
    return PackScaling._instance;
  }

  /** Average active players per side rounded up (ceil((sideA + sideB) / 2), min 1). */
  humanAveragePerSide(players: Record<string, PackPlayerLike>): number {
    let sideA = 0;
    let sideB = 0;
    for (const player of Object.values(players)) {
      if (player.role !== "player") continue;
      if (player.side === "a") sideA += 1;
      else if (player.side === "b") sideB += 1;
    }
    return Math.max(1, Math.ceil((sideA + sideB) / 2));
  }

  /** Uses the frozen per-turn snapshot when present, otherwise the current human average. */
  turnEffectivePlayersPerSide(state: PackGameStateLike): number {
    const frozen = state.turn?.packPlayersPerSide;
    if (typeof frozen === "number" && Number.isFinite(frozen) && frozen >= 1) {
      return Math.floor(frozen);
    }
    return this.humanAveragePerSide(state.players);
  }

  /** The unrounded pack for a formula: base + perPlayer * players per side. */
  rawSize(formula: PackFormula, playersPerSide: number): number {
    return formula.base + formula.perPlayer * playersPerSide;
  }

  /** The pack for a formula, rounded to the nearest spawn and kept within 1 to MAX_PACK. */
  sizeFor(formula: PackFormula, playersPerSide: number): number {
    const raw = this.rawSize(formula, playersPerSide);
    if (!Number.isFinite(raw)) return 1;
    return Math.min(MAX_PACK, Math.max(1, Math.round(raw)));
  }

  /** Spawns granted per purchase for a shop category; heroes and unlock-mode units always stay 1. */
  packSizeForCategory(
    category: string,
    playersPerSide: number,
    gameplay: GameplayConfig,
  ): number {
    if (category === "heroes") return 1;
    if (SpawnModes.instance.isUnlock(category, gameplay)) return 1;
    if (category === "reinforcements") return this.sizeFor(gameplay.packScaling.reinforcements, playersPerSide);
    if (category === "vehicles") return this.sizeFor(gameplay.packScaling.vehicles, playersPerSide);
    return 1;
  }
}
