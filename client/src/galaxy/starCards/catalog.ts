// Star-card unlock rows from Persistence/Catalog, keyed by native rank, and the tab groups the shop shows.
import cards from "./unlock-cards.json";
import { gameAsset } from "../../ui/gameAssets";

export type StarCardKind = "boost" | "ability";
export type TrooperClassName = "Assault" | "Heavy" | "Officer" | "Specialist";

export type StarCardEntry = {
  bit: number;
  class: TrooperClassName;
  rank: number;
  name: string;
  kind: StarCardKind;
  title: string;
};

/** One tile in the collection grid: native gate rank, kind, and Frostbite Small art. */
export type PreviewCard = { id: string; rank: number; kind: StarCardKind; art: string };

/** A titled grid of cards inside one tab. */
export type StarCardSection = { title: string; cards: PreviewCard[] };

/** One tab of the unlock page. */
export type StarCardTab = { id: string; label: string; sections: StarCardSection[] };

export const TROOPER_CLASSES: TrooperClassName[] = [
  "Assault",
  "Heavy",
  "Officer",
  "Specialist",
];

// Turns Catalog aliases into a short collection title.
function titleFromName(name: string): string {
  const rest = name.replace(/^.+?_\d+_/, "").replace(/_/g, " ");
  return rest.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

const ENTRIES: StarCardEntry[] = (cards as Omit<StarCardEntry, "title">[]).map((card) => ({
  ...card,
  title: titleFromName(card.name),
}));

/** All catalog star cards for one trooper class. */
export function cardsForClass(trooperClass: TrooperClassName): StarCardEntry[] {
  return ENTRIES.filter((card) => card.class === trooperClass);
}

/** Shop tier (index into the star-unlocks rungs) that opens a card; mirrors the server's rank snap. */
export function cardTier(card: { rank: number }, tierRanks: readonly number[]): number {
  let best = 0;
  tierRanks.forEach((rank, index) => {
    if (rank <= card.rank) best = index;
  });
  return best;
}

/** True when the card's tier is at or below the tier being shown. */
export function cardUnlocked(card: { rank: number }, tierRanks: readonly number[], tier: number): boolean {
  return cardTier(card, tierRanks) <= tier;
}

/** Class-neutral trooper grid: Assault Small textures, in the game's order (rank, then slot). */
export function previewCards(): PreviewCard[] {
  return cardsForClass("Assault")
    .map((card, index) => ({
      id: `trooper-${card.bit}`,
      rank: card.rank,
      kind: card.kind,
      art: gameAsset(`shop/starcards/${String(index + 1).padStart(2, "0")}.png`),
    }))
    .sort((a, b) => a.rank - b.rank);
}

// Builds numbered cards from a folder of 01.png.. and their gate ranks (Persistence/Catalog G_* gates).
function folder(dir: string, id: string, ranks: number[], abilities: number[] = []): PreviewCard[] {
  return ranks
    .map((rank, i) => ({
      id: `${id}-${i + 1}`,
      rank,
      kind: (abilities.includes(i + 1) ? "ability" : "boost") as StarCardKind,
      art: gameAsset(`shop/starcards/${dir}/${String(i + 1).padStart(2, "0")}.png`),
    }))
    .sort((a, b) => a.rank - b.rank);
}

/** Every tab, with the cards each one maps onto (ranks from the BF2 catalog gates). */
export function starCardTabs(): StarCardTab[] {
  const troopers = previewCards();
  return [
    {
      id: "troopers",
      label: "Troopers",
      sections: [
        { title: "Boost cards", cards: troopers.filter((card) => card.kind === "boost") },
        { title: "Ability cards", cards: troopers.filter((card) => card.kind === "ability") },
      ],
    },
    {
      id: "reinforcements",
      label: "Reinforcements",
      sections: [
        { title: "Enforcer cards", cards: folder("enforcer", "enforcer", [10, 2, 2, 5, 5]) },
        { title: "Aerial cards", cards: folder("aerial", "aerial", [5, 5, 2, 2, 10]) },
      ],
    },
    {
      id: "heroes",
      label: "Heroes",
      sections: [{ title: "Hero cards", cards: folder("heroes", "hero", [10, 15, 20, 15, 2, 5, 5, 20, 2]) }],
    },
    {
      id: "vehicles",
      label: "Vehicles",
      sections: [{ title: "Vehicle cards", cards: folder("vehicles", "vehicle", [10, 2, 10, 2, 5, 5], [4, 5, 6]) }],
    },
    {
      id: "starfighters",
      label: "Starfighters",
      sections: [
        { title: "Starfighter cards", cards: folder("fighters", "fighter", [2, 2, 5, 10, 5, 20, 20, 15, 15], [1, 2, 3]) },
      ],
    },
  ];
}
