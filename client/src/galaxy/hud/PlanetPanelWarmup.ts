// Planet card hero art per world look, plus a warm-up (art decode, web fonts) so the first planet click does not hitch.
import type { PlanetLook } from "../model/types.js";
import city from "../../assets/planet-cards/city.webp";
import desert from "../../assets/planet-cards/desert.webp";
import forest from "../../assets/planet-cards/forest.webp";
import gas from "../../assets/planet-cards/gas.webp";
import ice from "../../assets/planet-cards/ice.webp";
import jungle from "../../assets/planet-cards/jungle.webp";
import lava from "../../assets/planet-cards/lava.webp";
import ocean from "../../assets/planet-cards/ocean.webp";
import rock from "../../assets/planet-cards/rock.webp";

/** Hero art for the planet card, one BF2 front-end planet render per look (sources in `SOURCES.md`). */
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
