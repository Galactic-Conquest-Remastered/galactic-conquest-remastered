// Planet card hero art per world look, plus a warm-up (art decode, web fonts) so the first planet click does not hitch.
import type { PlanetLook } from "../model/types.js";
import { gameAsset } from "../../ui/gameAssets";

// Bump when a planet-cards file changes: replaced files keep their URL, so an open app would show the cached image.
const ART_REV = "2026-12-06b";

// URL of one look's card art.
const art = (look: PlanetLook): string => `${gameAsset(`planet-cards/${look}.webp`)}?v=${ART_REV}`;

const city = art("city");
const desert = art("desert");
const forest = art("forest");
const gas = art("gas");
const ice = art("ice");
const jungle = art("jungle");
const lava = art("lava");
const ocean = art("ocean");
const rock = art("rock");

/** Hero art for the planet card: a 3840x1875 offline render of our own planet shader per look. */
export const PLANET_CARD_ART: Readonly<Record<PlanetLook, string>> = {
  city,
  desert,
  forest,
  gas,
  ice,
  jungle,
  lava,
  ocean,
  rock,
};

// Every face the card draws; each one would otherwise fetch and relayout on first selection.
const CARD_FONTS = [
  '400 15px Aurebesh',
  '500 40px "Roboto Condensed"',
  '500 15px "Roboto Condensed"',
  '400 14px Roboto',
] as const;

let fontsLoading = false;
// Decoded art per look, held so it stays referenced for the session.
const warmArt = new Map<PlanetLook, HTMLImageElement>();

/** Decodes the card art for these looks and loads the card fonts, once each per session; failures are ignored. */
export function warmPlanetPanel(looks: Iterable<PlanetLook>): void {
  if (typeof document === "undefined") return;
  if (!fontsLoading && document.fonts) {
    fontsLoading = true;
    for (const font of CARD_FONTS) void document.fonts.load(font).catch(() => undefined);
  }
  for (const look of looks) {
    if (warmArt.has(look)) continue;
    const img = new Image();
    img.decoding = "async";
    img.src = PLANET_CARD_ART[look];
    warmArt.set(look, img);
    void img.decode().catch(() => undefined);
  }
}
