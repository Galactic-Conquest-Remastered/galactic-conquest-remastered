// Shop card art: in-game captures and Battlefront Wiki Collection / spawn stills, plus Frostbite upgrade plates.
import { gameAsset } from "../ui/gameAssets";

const FULLBODY = "shop/fullbody";
const UPGRADES = "shop/upgrades";

// Bump when any file under game-assets/shop changes: the files keep their URL, so an open app would show the cached old image.
const ART_REV = "2026-11-27b";

// URL for a Collection / spawn-screen still.
function fullbody(file: string): string {
  return `${gameAsset(`${FULLBODY}/${file}.png`)}?v=${ART_REV}`;
}

// URL for a Frostbite upgrade-plate PNG.
function upgradeArt(file: string): string {
  return `${gameAsset(`${UPGRADES}/${file}.png`)}?v=${ART_REV}`;
}

/** Catalog item id (or `factionId:itemId`) → shop card art URL. Item ids are unique across factions. */
export const SHOP_CARD_ART: Partial<Record<string, string>> = {
  "rebel-rocket-trooper": fullbody("rebel-rocket-trooper"),
  "rebel-wookiee-warrior": fullbody("wookiee-warrior"),
  "republic-wookiee-warrior": fullbody("wookiee-warrior"),
  "rebel-ewok-hunter": fullbody("rebel-ewok-hunter"),
  "republic-clone-commando": fullbody("republic-clone-commando"),
  luke: fullbody("luke"),
  leia: fullbody("leia"),
  han: fullbody("han"),
  rey: fullbody("rey"),
  yoda: fullbody("yoda"),
  chewbacca: fullbody("chewbacca"),
  lando: fullbody("lando"),
  finn: fullbody("finn"),
  anakin: fullbody("anakin"),
  "obi-wan": fullbody("obi-wan"),
  bb8: fullbody("bb8"),
  "empire-rocket-trooper": fullbody("empire-rocket-trooper"),
  "cis-rocket-trooper": fullbody("cis-rocket-trooper"),
  "empire-isb-agent": fullbody("empire-isb-agent"),
  "empire-death-trooper": fullbody("empire-death-trooper"),
  "empire-at-st": fullbody("at-st"),
  "first-order-at-st": fullbody("at-st"),
  "resistance-at-st": fullbody("at-st"),
  vader: fullbody("vader"),
  iden: fullbody("iden"),
  bossk: fullbody("bossk"),
  boba: fullbody("boba"),
  maul: fullbody("maul"),
  emperor: fullbody("emperor"),
  kylo: fullbody("kylo"),
  phasma: fullbody("phasma"),
  dooku: fullbody("dooku"),
  grievous: fullbody("grievous"),
  bb9e: fullbody("bb9e"),
  "republic-jump-trooper": fullbody("republic-jump-trooper"),
  "resistance-jump-trooper": fullbody("resistance-jump-trooper"),
  "first-order-jet-trooper": fullbody("first-order-jet-trooper"),
  "republic-arc-trooper": fullbody("republic-arc-trooper"),
  "republic-tx-130": fullbody("republic-tx-130"),
  "republic-at-rt": fullbody("at-rt"),
  "rebel-at-rt": fullbody("at-rt"),
  "cis-super-battle-droid": fullbody("cis-super-battle-droid"),
  "cis-commando-droid": fullbody("cis-commando-droid"),
  "cis-droideka": fullbody("cis-droideka"),
  "cis-aat": fullbody("cis-aat"),
  "resistance-spy": fullbody("resistance-spy"),
  "resistance-gunner": fullbody("resistance-gunner"),
  "first-order-flametrooper": fullbody("first-order-flametrooper"),
  "first-order-sith-trooper": fullbody("first-order-sith-trooper"),
  "gun-tier": upgradeArt("gun-tier"),
  "star-level": upgradeArt("star-level"),
  "star-unlocks": upgradeArt("star-unlocks"),
  "gun-attachments": upgradeArt("gun-attachments"),
};
