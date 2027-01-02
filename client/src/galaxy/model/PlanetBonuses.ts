// What a planet bonus row shows: whether it counts without a shop, its card title, and which side to mark.
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { hasBattlefrontPlus } from "../../mods/catalog/ModCatalogStore.js";
import type { CampaignView } from "../../net/wire/view.js";
import type { Side } from "../../net/wire/primitives.js";
import type { GalaxyViewState, PlanetBonusView } from "./types.js";

/** Titles of bonus rows that are not named after a shop item. */
const BONUS_TITLES: Partial<Record<PlanetBonusView["type"], string>> = {
  "battle-income": "Battle income",
  shipyard: "Shipyard",
  "trade-hub": "Trade hub",
};

/** Word put before a unit name that both playing sides field. */
const UNIT_PREFIXES: Record<string, string> = {
  "rebel-alliance": "Rebel",
  "galactic-empire": "Imperial",
  "galactic-republic": "Republic",
  "separatist-alliance": "Separatist",
  resistance: "Resistance",
  "first-order": "First Order",
};

type Factions = GalaxyViewState["factions"];

/** True when the campaign has a shop; a Battlefront+ campaign has none whatever its saved flag says. */
export function shopRuns(settings: CampaignView["settings"]): boolean {
  return settings.shopEnabled && !hasBattlefrontPlus(settings.mods);
}

/** True when the row does something in this campaign: a bonus about a shop item needs the shop. */
export function bonusCounts(bonus: object, hasShop: boolean): boolean {
  return hasShop || !("itemId" in bonus);
}

/** Card title of a bonus row; a unit name both playing sides field says whose it is. */
export function planetBonusLabel(bonus: PlanetBonusView, factions: Factions): string {
  if (!("itemId" in bonus)) return BONUS_TITLES[bonus.type] ?? bonus.type;
  const items = [factions.a, factions.b].map((faction) => ({ faction, units: ShippedCatalog.instance.factionItems(faction.id) }));
  const shared = items.every(({ units }) => units.some((unit) => unit.name === bonus.itemName));
  const own = shared ? items.find(({ units }) => units.some((unit) => unit.id === bonus.itemId)) : undefined;
  const prefix = own && UNIT_PREFIXES[own.faction.id];
  return prefix ? `${prefix} ${bonus.itemName}` : bonus.itemName;
}

/** Side to mark with its emblem: a one-sided bonus whose title is no faction's unit (income, ships, upgrades). */
export function bonusMarkSide(bonus: PlanetBonusView, factions: Factions): Side | null {
  const scoped = (["a", "b"] as const).filter((side) => bonus.factions?.includes(factions[side].id));
  const [own] = scoped;
  if (scoped.length !== 1 || !own) return null;
  const isUnit = "itemId" in bonus && ShippedCatalog.instance.factionItems(factions[own].id).some((unit) => unit.id === bonus.itemId);
  return isUnit ? null : own;
}
