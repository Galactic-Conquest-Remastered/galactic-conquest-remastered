// Readers for what a live battle leaves on the host PC: gc-master's match config in the plugin folder and the host's Kyber log lines.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseLuaLiteral } from "./LuaLiteral.js";

/** The parts of gc-master's match config (`server/gc-config.lua`) the live checks read. */
export type MatchConfig = {
  teams: Record<string, "a" | "b">;
  /** True when an AI plays a side: singleplayer and co-op. */
  singleplayer: boolean;
  botFillTeams?: boolean;
  botFillCapacity?: boolean;
  budget: Record<"a" | "b", Record<string, number>>;
  botBudget: Record<"a" | "b", Record<string, number>>;
  units: Array<{ itemId: string; side: "a" | "b" | null; assetNames: string[]; category: string }>;
  /** Gun and star-card limits; absent when the shop is off. */
  revokedUnlocks?: { a: number[]; b: number[] };
  starLevels?: { a: number; b: number };
  progressionTiers?: Record<"a" | "b", { gunTier: number; attachmentTier: number; cardRank: number }>;
};

/** Reads the battle's match config from the host's plugin folder `pluginDir`; gc-master deletes it when the battle stops. */
export function readMatchConfig(pluginDir: string): MatchConfig {
  return parseLuaLiteral(readFileSync(join(pluginDir, "server", "gc-config.lua"), "utf8")) as unknown as MatchConfig;
}

/** `text` with each run of identical adjacent lines kept once. Some launches write every Kyber log line twice in the
 * same millisecond (one game: the doubled lines carry the same RPC port), which would double every count. */
export function withoutDoubledLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line, index, lines) => index === 0 || line !== lines[index - 1])
    .join("\n");
}
