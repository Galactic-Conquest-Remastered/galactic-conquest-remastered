// Music catalog: every Opus track in game-assets, tagged by bucket and faction folder (`music/<bucket>/<factions>/<name>.ogg`).
import { z } from "zod";
import { appLog, describeError } from "../app/AppLog";
import { gameAsset, MUSIC_LIST } from "./gameAssets";

export type MusicBucket =
  | "menu"
  | "ambient"
  | "battle"
  | "final-battle";

export type MusicTrack = {
  url: string;
  name: string;
  bucket: MusicBucket;
  /** Faction ids this track fits; empty means any faction. */
  factions: string[];
};

const MusicList = z.array(z.string());

// Parses one track path into a tagged track, or null when the path does not follow the layout.
// `battle/final-battle/...` is its own bucket; the folder right above the file names its factions.
export function parseTrackPath(path: string, url: string): MusicTrack | null {
  const m = /music\/(.+)\.ogg$/.exec(path);
  if (!m) return null;
  const parts = m[1].split("/");
  if (parts.length < 2) return null;
  const name = parts[parts.length - 1];
  let bucket = parts[0];
  let folders = parts.slice(1, -1);
  if (bucket === "battle" && folders[0] === "final-battle") {
    bucket = "final-battle";
    folders = folders.slice(1);
  }
  const faction = folders[folders.length - 1] ?? "any";
  return {
    url,
    name,
    bucket: bucket as MusicBucket,
    factions: faction === "any" ? [] : faction.split("+"),
  };
}

/** Tagged tracks for paths under game-assets (`music/<bucket>/<factions>/<name>.ogg`); paths off the layout are dropped. */
export function tracksFromPaths(paths: readonly string[]): MusicTrack[] {
  return paths.map((path) => parseTrackPath(path, gameAsset(path))).filter((t): t is MusicTrack => t !== null);
}

let loadedTracks: readonly MusicTrack[] = [];

/** The tracks read by loadMusicTracks; empty until it finishes. */
export function musicTracks(): readonly MusicTrack[] {
  return loadedTracks;
}

/** Reads the music list from game-assets; returns true when loaded cleanly. */
export async function loadMusicTracks(): Promise<boolean> {
  try {
    const res = await fetch(gameAsset(MUSIC_LIST));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    loadedTracks = tracksFromPaths(MusicList.parse(await res.json()));
    return true;
  } catch (err) {
    appLog("warn", "music", `No music list: ${describeError(err)}`);
    return false;
  }
}

/** Replaces the loaded catalog (tests only). */
export function setMusicTracksForTests(tracks: readonly MusicTrack[]): void {
  loadedTracks = tracks;
}

// Tracks in the given buckets that fit any of the factions (all tracks when no factions are known).
export function pickTracks(
  tracks: readonly MusicTrack[],
  buckets: readonly MusicBucket[],
  factions: readonly string[],
): MusicTrack[] {
  return tracks.filter(
    (t) =>
      buckets.includes(t.bucket) &&
      (t.factions.length === 0 || factions.length === 0 || t.factions.some((f) => factions.includes(f))),
  );
}

/** A uniform random float in [0, 1). */
export type RandomSource = () => number;

// Crypto-backed random float, falling back to Math.random where crypto is missing.
export function cryptoRandom(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 2 ** 32;
  }
  return Math.random();
}

// Fisher-Yates shuffle of a copy; the result never starts on `avoidFirst` when another track exists.
export function shuffleTracks(
  tracks: readonly MusicTrack[],
  avoidFirst: string | null,
  random: RandomSource = cryptoRandom,
): MusicTrack[] {
  const out = [...tracks];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  if (out.length > 1 && out[0].url === avoidFirst) {
    const j = 1 + Math.floor(random() * (out.length - 1));
    [out[0], out[j]] = [out[j], out[0]];
  }
  return out;
}
