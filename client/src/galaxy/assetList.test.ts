// Guards scripts/build/assets.json against drift: every file the code asks for must be listed there.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOP_CARD_ART } from "./shopArt.js";
import { starCardTabs } from "./starCards/catalog.js";

type AssetList = { groups: { files: { path: string }[] }[] };

const list = JSON.parse(readFileSync(resolve(process.cwd(), "../scripts/build/assets.json"), "utf8")) as AssetList;
const listed = new Set(list.groups.flatMap((group) => group.files.map((file) => file.path)));

// The repo path of a file the dev server serves from client/game-assets.
const repoPath = (url: string) => `client${decodeURIComponent(url.split("?")[0])}`;

describe("asset list", () => {
  it("lists every shop picture", () => {
    const wanted = Object.values(SHOP_CARD_ART).map((url) => repoPath(url ?? ""));
    expect(wanted.filter((path) => !listed.has(path))).toEqual([]);
  });

  it("lists every star card picture", () => {
    const wanted = starCardTabs().flatMap((tab) => tab.sections.flatMap((section) => section.cards.map((card) => repoPath(card.art))));
    expect(wanted.filter((path) => !listed.has(path))).toEqual([]);
  });
});
