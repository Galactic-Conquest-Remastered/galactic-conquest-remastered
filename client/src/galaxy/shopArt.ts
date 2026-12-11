// Shop card art: in-game captures and Battlefront Wiki Collection / spawn stills, plus Frostbite upgrade plates.
import { gameAsset } from "../ui/gameAssets";

const FULLBODY = "shop/fullbody";
const UPGRADES = "shop/upgrades";

// Bump when any file under game-assets/shop changes: the files keep their URL, so an open app would show the cached old image.
const ART_REV = "2026-12-10c";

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
  // Battlefront+ reinforcements and heroes (in-game Collection captures).
  ahsoka: fullbody("ahsoka"),
  "cal-kestis": fullbody("cal-kestis"),
  cardinal: fullbody("cardinal"),
  "cis-aqua-droid": fullbody("cis-aqua-droid"),
  "cis-combat-magnaguard": fullbody("cis-combat-magnaguard"),
  "cis-magnaguard-protector": fullbody("cis-magnaguard-protector"),
  "cis-tactical-droid": fullbody("cis-tactical-droid"),
  cody: fullbody("cody"),
  "dagan-gera": fullbody("dagan-gera"),
  dengar: fullbody("dengar"),
  "din-djarin": fullbody("din-djarin"),
  "empire-purge-trooper": fullbody("empire-purge-trooper"),
  "empire-royal-guard": fullbody("empire-royal-guard"),
  "empire-shock-trooper": fullbody("empire-shock-trooper"),
  "empire-viper-probe-droid": fullbody("empire-viper-probe-droid"),
  "first-order-guavian": fullbody("first-order-guavian"),
  "first-order-riot-control-trooper": fullbody("first-order-riot-control-trooper"),
  "first-order-stormtrooper-commander": fullbody("first-order-stormtrooper-commander"),
  greedo: fullbody("greedo"),
  hunter: fullbody("hunter"),
  "ig-88": fullbody("ig-88"),
  jango: fullbody("jango"),
  "maz-kanata": fullbody("maz-kanata"),
  merrin: fullbody("merrin"),
  "nien-nunb": fullbody("nien-nunb"),
  padme: fullbody("padme"),
  pyre: fullbody("pyre"),
  "rebel-commando": fullbody("rebel-commando"),
  "rebel-honor-guard": fullbody("rebel-honor-guard"),
  "rebel-pilot": fullbody("rebel-pilot"),
  "rebel-saboteur": fullbody("rebel-saboteur"),
  "republic-clone-engineer": fullbody("republic-clone-engineer"),
  "republic-clone-flametrooper": fullbody("republic-clone-flametrooper"),
  "republic-clone-gunner": fullbody("republic-clone-gunner"),
  "republic-clone-sharpshooter": fullbody("republic-clone-sharpshooter"),
  "republic-gungan-warrior": fullbody("republic-gungan-warrior"),
  "resistance-combat-medic": fullbody("resistance-combat-medic"),
  "resistance-smuggler": fullbody("resistance-smuggler"),
  rex: fullbody("rex"),
  "second-sister": fullbody("second-sister"),
  shriv: fullbody("shriv"),
  thrawn: fullbody("thrawn"),
  ventress: fullbody("ventress"),
  "gun-tier": upgradeArt("gun-tier"),
  "star-level": upgradeArt("star-level"),
  "star-unlocks": upgradeArt("star-unlocks"),
  "gun-attachments": upgradeArt("gun-attachments"),
};
