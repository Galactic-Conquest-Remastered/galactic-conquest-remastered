// Faction emblem lookup: the canon mark for each shipped faction id, white for dark UI.
import cisEmblem from "../assets/faction-cis.svg";
import empireEmblem from "../assets/faction-empire.svg";
import firstOrderEmblem from "../assets/faction-first-order.svg";
import rebelEmblem from "../assets/faction-rebel.svg";
import republicEmblem from "../assets/faction-republic.svg";

// Resistance wears the same starbird as the Rebel Alliance in canon.
const EMBLEMS: Record<string, string> = {
  "rebel-alliance": rebelEmblem,
  "galactic-empire": empireEmblem,
  "galactic-republic": republicEmblem,
  "separatist-alliance": cisEmblem,
  resistance: rebelEmblem,
  "first-order": firstOrderEmblem,
};

// Emblem image for a faction id, or null when none ships.
export function emblemUrl(factionId: string): string | null {
  return EMBLEMS[factionId] ?? null;
}

type FactionEmblemProps = {
  factionId: string;
  size: number;
};

// White faction mark that fits a square box.
export function FactionEmblem({ factionId, size }: FactionEmblemProps) {
  const url = emblemUrl(factionId);
  if (!url) return null;
  return (
    <img
      src={url}
      width={size}
      height={size}
      alt=""
      draggable={false}
      style={{ objectFit: "contain", display: "block" }}
    />
  );
}
