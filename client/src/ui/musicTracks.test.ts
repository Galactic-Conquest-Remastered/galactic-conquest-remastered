// Checks music path tagging, the game-assets music list, and faction filtering.
import { describe, expect, it } from "vitest";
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
