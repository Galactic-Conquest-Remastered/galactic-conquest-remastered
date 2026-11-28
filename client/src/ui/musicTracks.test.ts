// Checks music path tagging and faction filtering against the bundled catalog.
import { describe, expect, it } from "vitest";
import { MUSIC_TRACKS, parseTrackPath, pickTracks, shuffleTracks, type MusicTrack } from "./musicTracks";

describe("musicTracks", () => {
  it("parses bucket and faction folders", () => {
    expect(parseTrackPath("../assets/music/ambient/galactic-empire+first-order/x.ogg", "u")).toEqual({
      url: "u",
      name: "x",
      bucket: "ambient",
      factions: ["galactic-empire", "first-order"],
    });
    expect(parseTrackPath("../assets/music/menu/any/y.ogg", "u")?.factions).toEqual([]);
    expect(parseTrackPath("bad/path.ogg", "u")).toBeNull();
  });

  it("files battle tracks by era and final-battle tracks as their own bucket", () => {
    expect(parseTrackPath("../assets/music/battle/rebel-alliance+galactic-empire/x.ogg", "u")).toEqual({
      url: "u",
      name: "x",
      bucket: "battle",
      factions: ["rebel-alliance", "galactic-empire"],
    });
    expect(parseTrackPath("../assets/music/battle/final-battle/mandalorian blockade.ogg", "u")).toEqual({
      url: "u",
      name: "mandalorian blockade",
      bucket: "final-battle",
      factions: [],
    });
    expect(parseTrackPath("../assets/music/battle/final-battle/resistance+first-order/y.ogg", "u")?.factions).toEqual([
      "resistance",
      "first-order",
    ]);
  });

  it("bundles every bucket", () => {
    const buckets = new Set(MUSIC_TRACKS.map((t) => t.bucket));
    for (const b of ["menu", "ambient", "battle", "final-battle"]) {
      expect(buckets.has(b as never)).toBe(true);
    }
  });

  it("keeps any-faction tracks and drops other eras", () => {
    const rebel = pickTracks(MUSIC_TRACKS, ["ambient"], ["rebel-alliance"]);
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
