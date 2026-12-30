// Which shop units a game's bots spawned, read from the plugin's kit lines in a game log.
import { withoutDoubledLines, type MatchConfig } from "./MatchConfig.js";

/** A kit or asset path reduced to the name the two share: lowercase basename without the bot copy's suffix. */
function kitName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).toLowerCase().replace(/_ap(?=_|$)/g, "");
}

/** How often each unit of `side` in `category` spawned after the log's start; humans in these runs stay idle. */
export function unitSpawns(log: string, config: MatchConfig, side: "a" | "b", category: string): Record<string, number> {
  const team = Number(Object.entries(config.teams).find(([, value]) => value === side)?.[0]);
  const units = config.units.filter((unit) => unit.category === category && (unit.side === side || unit.side === null));
  const counts: Record<string, number> = {};
  for (const [, kit] of withoutDoubledLines(log).matchAll(new RegExp(`GC_KIT team=${team} .*?kit=(\\S+)`, "g"))) {
    const unit = units.find((row) => row.assetNames.some((asset) => kitName(asset) === kitName(kit)));
    if (unit) counts[unit.itemId] = (counts[unit.itemId] ?? 0) + 1;
  }
  return counts;
}
