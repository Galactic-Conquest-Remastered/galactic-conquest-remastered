// Checks music path tagging, the game-assets music list, and faction filtering.
import { existsSync, openSync, readdirSync, readFileSync, readSync, closeSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { selectBedTracks } from "./music";
import { parseTrackPath, pickTracks, shuffleTracks, tracksFromPaths, type MusicTrack } from "./musicTracks";

// A music list as the build writes it: one track per bucket, plus an any-faction and an other-era ambient track.
const LISTED = tracksFromPaths([
  "music/menu/any/theme.ogg",
  "music/ambient/any/calm.ogg",
  "music/ambient/rebel-alliance+resistance/anh.ogg",
  "music/ambient/galactic-republic+separatist-alliance/clones.ogg",
  "music/battle/rebel-alliance+galactic-empire/hoth.ogg",
  "music/battle/final-battle/blockade.ogg",
  "music/not-a-track.ogg",
]);

describe("musicTracks", () => {
  it("parses bucket and faction folders", () => {
    expect(parseTrackPath("music/ambient/galactic-empire+first-order/x.ogg", "u")).toEqual({
      url: "u",
      name: "x",
      bucket: "ambient",
      factions: ["galactic-empire", "first-order"],
    });
    expect(parseTrackPath("music/menu/any/y.ogg", "u")?.factions).toEqual([]);
    expect(parseTrackPath("bad/path.ogg", "u")).toBeNull();
  });

  it("files battle tracks by era and final-battle tracks as their own bucket", () => {
    expect(parseTrackPath("music/battle/rebel-alliance+galactic-empire/x.ogg", "u")).toEqual({
      url: "u",
      name: "x",
      bucket: "battle",
      factions: ["rebel-alliance", "galactic-empire"],
    });
    expect(parseTrackPath("music/battle/final-battle/mandalorian blockade.ogg", "u")).toEqual({
      url: "u",
      name: "mandalorian blockade",
      bucket: "final-battle",
      factions: [],
    });
    expect(parseTrackPath("music/battle/final-battle/resistance+first-order/y.ogg", "u")?.factions).toEqual([
      "resistance",
      "first-order",
    ]);
  });

  it("reads every bucket from the music list, drops paths off the layout, and serves tracks from game-assets", () => {
    expect(LISTED).toHaveLength(6);
    expect(LISTED[0]?.url).toBe("/game-assets/music/menu/any/theme.ogg");
    const buckets = new Set(LISTED.map((t) => t.bucket));
    for (const b of ["menu", "ambient", "battle", "final-battle"]) {
      expect(buckets.has(b as never)).toBe(true);
    }
  });

  it("keeps any-faction tracks and drops other eras", () => {
    const rebel = pickTracks(LISTED, ["ambient"], ["rebel-alliance"]);
    expect(rebel.some((t) => t.factions.length === 0)).toBe(true);
    expect(rebel.some((t) => t.factions.includes("rebel-alliance"))).toBe(true);
    expect(rebel.some((t) => t.factions.includes("separatist-alliance") && !t.factions.includes("rebel-alliance"))).toBe(false);
  });

  it("shuffles every track exactly once and never opens on the avoided track", () => {
    const tracks: MusicTrack[] = ["a", "b", "c", "d"].map((url) => ({ url, name: url, bucket: "ambient", factions: [] }));
    for (let run = 0; run < 200; run++) {
      const order = shuffleTracks(tracks, "a");
      expect(order.map((t) => t.url).sort()).toEqual(["a", "b", "c", "d"]);
      expect(order[0].url).not.toBe("a");
    }
    expect(shuffleTracks(tracks.slice(0, 1), "a").map((t) => t.url)).toEqual(["a"]);
  });

  it("produces different orders across runs", () => {
    const tracks: MusicTrack[] = Array.from({ length: 8 }, (_, i) => ({ url: `t${i}`, name: `t${i}`, bucket: "ambient", factions: [] }));
    const orders = new Set(Array.from({ length: 20 }, () => shuffleTracks(tracks, null).map((t) => t.url).join()));
    expect(orders.size).toBeGreaterThan(1);
  });
});

// Reads every shipped faction id from content/factions/*.faction.json.
function shippedFactionIds(rootDir: string): string[] {
  const dir = join(rootDir, "content", "factions");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".faction.json"))
    .map((name) => (JSON.parse(readFileSync(join(dir, name), "utf8")) as { id: string }).id)
    .sort();
}

// Reads the first 4 bytes of a file to verify the Ogg container header.
function readMagic(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, n).toString("latin1");
  } finally {
    closeSync(fd);
  }
}

const repoRoot = resolve(process.cwd(), "..");
const gameAssetsDir = join(repoRoot, "client", "game-assets");
const musicListPath = join(gameAssetsDir, "music.json");
const hasInstalledMusic = existsSync(join(gameAssetsDir, "music")) && existsSync(musicListPath);

describe.skipIf(!hasInstalledMusic)("game-assets music coverage across every matchup", () => {
  it("keeps music.json synced to non-empty Ogg files for menu, ambient, and battle", () => {
    const listed = JSON.parse(readFileSync(musicListPath, "utf8")) as string[];
    const tracks = tracksFromPaths(listed);
    expect(tracks.length).toBe(listed.length);
    for (const path of listed) {
      const full = join(gameAssetsDir, path);
      expect(existsSync(full), `${path} missing on disk`).toBe(true);
      expect(statSync(full).size, `${path} empty`).toBeGreaterThan(0);
      expect(readMagic(full), `${path} is not OggS`).toBe("OggS");
    }
    expect(selectBedTracks(tracks, { kind: "menu" }).length).toBeGreaterThan(0);
  });

  it("provides ambient and battle tracks for every faction and every matchup pair", () => {
    const listed = JSON.parse(readFileSync(musicListPath, "utf8")) as string[];
    const tracks = tracksFromPaths(listed);
    const factions = shippedFactionIds(repoRoot);
    expect(factions.length).toBeGreaterThanOrEqual(6);

    for (const a of factions) {
      for (const b of factions) {
        if (a === b) continue;
        for (const viewFactions of [[a], [b], [a, b]]) {
          const ambient = selectBedTracks(tracks, { kind: "ambient", factions: viewFactions });
          const battle = selectBedTracks(tracks, { kind: "battle", factions: viewFactions, final: false });
          const finalBattle = selectBedTracks(tracks, { kind: "battle", factions: viewFactions, final: true });
          expect(ambient.length, `${a} vs ${b} (${viewFactions.join("+")}) ambient`).toBeGreaterThan(0);
          expect(battle.length, `${a} vs ${b} (${viewFactions.join("+")}) battle`).toBeGreaterThan(0);
          expect(finalBattle.length, `${a} vs ${b} (${viewFactions.join("+")}) final battle`).toBeGreaterThan(0);
        }
      }
    }
  });
});
